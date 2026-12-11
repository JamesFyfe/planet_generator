import { climateBake, sampleClimate } from "../climate/bake";
import { bilinearSample, bilinearScalar } from "../climate/grid";
import { latitudeRadians } from "../climate/temperature";
import { fbm } from "../noise/fractal";
import type { Vec3 } from "../noise/domainWarp";
import { PLANET_PARAM_REGISTRY, isWeatherVisualParam, type PlanetParams } from "../params";
import { createPrng } from "../prng";
import { clamp, cross, dot, smoothstep } from "../vec3";

/** No falling precipitation. */
export const PRECIP_NONE = 0;
/** Liquid precipitation. */
export const PRECIP_RAIN = 1;
/** Frozen precipitation. */
export const PRECIP_SNOW = 2;

/**
 * At or below this, precipitation is snow and rain is zero.
 * The window up to {@link RAIN_TEMPERATURE_C} crossfades the two.
 */
export const SNOW_TEMPERATURE_C = 0;
/** At or above this, precipitation is rain and snow is zero. */
export const RAIN_TEMPERATURE_C = 2;
/** Tropical bins start here. Snow is already gated off by the rain line. */
export const TROPICAL_TEMPERATURE_C = 20;

/**
 * Storm cells drift this far, in noise-space units, per second at wind
 * strength 1. A one-second step stays smooth, and a cell still crosses
 * the sky over a few minutes.
 */
export const STORM_DRIFT_PER_SECOND = 0.0016;

const STORM_FREQUENCY = 1.8;

export interface WeatherState {
  /** {@link PRECIP_NONE}, {@link PRECIP_RAIN}, or {@link PRECIP_SNOW}. */
  precipitation: number;
  /** Rain plus snow, in 0–1. */
  intensity: number;
  /** 0–1. Zero at or below {@link SNOW_TEMPERATURE_C}. */
  rain: number;
  /** 0–1. Zero at or above {@link RAIN_TEMPERATURE_C}. */
  snow: number;
  /** 0–1 local cloud cover, including storm decks. */
  cloudCover: number;
  /** 0–1. Coasts and cool marine air. */
  fog: number;
  /** Meters per second. */
  windSpeed: number;
  windX: number;
  windY: number;
  windZ: number;
  /** 0–1. Hot dry land. */
  dust: number;
  /** 0–1 heat haze on that same dry land. */
  haze: number;
  /** 0–1 advected storm cell. */
  storm: number;
  /** 0–1. Warm moist storms only. */
  lightning: number;
  /** 0–1. Near the magnetic poles, and only when the field is on. */
  aurora: number;
}

export interface WeatherCloudField {
  readonly width: number;
  readonly height: number;
  /**
   * RGBA8. R is mean cloud cover, G moisture, B rainfall, A wind-belt factor.
   * Storms are not baked: they drift with time in the shell shader.
   */
  readonly rgba: Uint8Array;
}

const FIELD_WIDTH = 64;
const FIELD_HEIGHT = 32;
const fieldCache = new Map<string, WeatherCloudField>();

/**
 * Weather at one direction. Null on an airless body (`atmosphereDensity` 0):
 * no precipitation, cloud deck, fog, dust, or aurora.
 * Deterministic in `(params, seed, direction, time)`. Freeze locks time at 0.
 */
export function sampleWeather(
  params: PlanetParams,
  direction: Vec3,
  timeSeconds: number,
): WeatherState | null {
  if (!(params.atmosphereDensity > 0)) return null;
  const dir = unit(direction);
  const climate = climateAt(params, dir);
  const time = frozenTime(params, timeSeconds);
  const wind = { x: climate.windX, y: climate.windY, z: climate.windZ };
  const stormCell = stormAmount(params, dir, time, wind);
  const gain = weatherGain(params.weatherIntensity);
  const storm = stormCell * Math.min(gain, 1);
  const temperature = climate.temperature;
  const snowGate = 1 - smoothstep(SNOW_TEMPERATURE_C, RAIN_TEMPERATURE_C, temperature);
  const rainGate = 1 - snowGate;
  const moist = Math.max(climate.moisture, climate.rainfall * 0.9);
  const rainSupport = smoothstep(0.2, 0.48, moist);
  const snowSupport = smoothstep(0.05, 0.32, Math.max(climate.moisture * 0.85, climate.rainfall));
  const source = clamp(climate.rainfall * 1.15 + climate.moisture * 0.38, 0, 1);

  let rain = (source * 0.82 + stormCell * 0.95) * rainGate * rainSupport;
  let snow = (source * 0.78 + stormCell * 1.05) * snowGate * snowSupport;
  const polar = smoothstep(1, -14, temperature);
  snow += stormCell * polar * snowSupport * 0.85;
  // The gates already close at the thresholds. Snap the closed side so a
  // tropical or polar sample cannot leak the other type through float error.
  if (temperature <= SNOW_TEMPERATURE_C) rain = 0;
  if (temperature >= RAIN_TEMPERATURE_C || temperature >= TROPICAL_TEMPERATURE_C) snow = 0;
  rain = clamp(rain * gain, 0, 1);
  snow = clamp(snow * gain, 0, 1);

  const windSpeed = windMetersPerSecond(params, wind, stormCell);
  const flow = steeredWind(dir, wind, storm);
  const arid = 1 - smoothstep(0.08, 0.3, climate.moisture);
  const hot = smoothstep(16, 30, temperature);
  const land = smoothstep(-4, 12, climate.seaRelativeHeight);
  const windy = smoothstep(3, 12, windSpeed);
  let dust = arid * hot * land * (0.3 + 0.42 * windy + 0.7 * stormCell) * gain;
  dust = clamp(dust * (1 - smoothstep(0.02, 0.28, rain)), 0, 1);
  const haze = clamp(
    arid * smoothstep(24, 38, temperature) * land * (0.22 + 0.6 * dust) * gain,
    0,
    1,
  );

  // The climate grid is tens of kilometers per cell, so the fog band has to
  // span more than one cell or a coast never reads as foggy.
  const near = Math.max(params.radius * 0.025, 400);
  const far = Math.max(params.radius * 0.11, 1_500);
  const coast =
    smoothstep(0, near * 0.25, climate.oceanDistance) *
    (1 - smoothstep(near, far, climate.oceanDistance));
  const cool = smoothstep(-6, 10, temperature) * (1 - smoothstep(16, 30, temperature));
  const damp = smoothstep(0.28, 0.62, climate.moisture);
  const marine = 1 - smoothstep(0, near * 0.25, climate.oceanDistance);
  let fog = Math.max(coast * (0.28 + 0.72 * cool * damp), marine * cool * damp * 0.5);
  fog = clamp(fog * (1 - arid * hot * 0.92) * gain, 0, 1);

  const mean = meanCloudCover(params, dir, climate.moisture, climate.rainfall);
  const stormCloud =
    storm *
    smoothstep(0.12, 0.48, climate.moisture) *
    (0.4 + 0.6 * clamp(params.cloudCoverage, 0, 1));
  const cloudCover = clamp(mean + stormCloud, 0, 1);
  const lightning = clamp(
    storm * rainGate * smoothstep(11, 20, temperature) * smoothstep(0.38, 0.72, climate.moisture),
    0,
    1,
  );

  let precipitation = PRECIP_NONE;
  if (snow > 0.03 && snow >= rain) precipitation = PRECIP_SNOW;
  else if (rain > 0.03) precipitation = PRECIP_RAIN;

  return {
    precipitation,
    intensity: clamp(rain + snow, 0, 1),
    rain,
    snow,
    cloudCover,
    fog,
    windSpeed,
    windX: flow.x,
    windY: flow.y,
    windZ: flow.z,
    dust,
    haze,
    storm,
    lightning,
    aurora: auroraAmount(params, dir),
  };
}

/**
 * Mean cloud cover on an equirectangular grid. Wet belts and windward
 * rainfall are bright; horse latitudes and dry interiors stay clear.
 * Cached per climate parameter set. Weather intensity does not rebuild it.
 */
export function weatherCloudField(params: PlanetParams): WeatherCloudField {
  const key = fieldKey(params);
  const hit = fieldCache.get(key);
  if (hit) return hit;
  const rgba = new Uint8Array(FIELD_WIDTH * FIELD_HEIGHT * 4);
  for (let y = 0; y < FIELD_HEIGHT; y++) {
    const v = (y + 0.5) / FIELD_HEIGHT;
    for (let x = 0; x < FIELD_WIDTH; x++) {
      const u = (x + 0.5) / FIELD_WIDTH;
      const dir = directionFromEquirect(u, v);
      const climate = climateAt(params, dir);
      const cover = meanCloudCover(params, dir, climate.moisture, climate.rainfall);
      const belt = windBelt(Math.abs((latitudeRadians(dir) * 180) / Math.PI));
      const offset = (y * FIELD_WIDTH + x) * 4;
      rgba[offset] = byte(cover);
      rgba[offset + 1] = byte(climate.moisture);
      rgba[offset + 2] = byte(clamp(climate.rainfall, 0, 1));
      rgba[offset + 3] = byte(clamp(belt / 1.25, 0, 1));
    }
  }
  const field: WeatherCloudField = { width: FIELD_WIDTH, height: FIELD_HEIGHT, rgba };
  fieldCache.set(key, field);
  return field;
}

/** Geographic pole tilted by a seeded longitude. The tilt is about 11°. */
export function magneticPole(params: PlanetParams): Vec3 {
  const rng = createPrng(params.seed + 0x4d4147);
  const longitude = rng.next() * Math.PI * 2;
  const tilt = 0.2;
  return {
    x: Math.sin(tilt) * Math.cos(longitude),
    y: Math.cos(tilt),
    z: Math.sin(tilt) * Math.sin(longitude),
  };
}

export function directionFromEquirect(u: number, v: number): Vec3 {
  const lon = (u - 0.5) * Math.PI * 2;
  const lat = (0.5 - v) * Math.PI;
  const cosLat = Math.cos(lat);
  return { x: cosLat * Math.cos(lon), y: Math.sin(lat), z: cosLat * Math.sin(lon) };
}

interface SurfaceClimate {
  temperature: number;
  moisture: number;
  rainfall: number;
  windX: number;
  windY: number;
  windZ: number;
  oceanDistance: number;
  seaRelativeHeight: number;
}

function climateAt(params: PlanetParams, dir: Vec3): SurfaceClimate {
  const bake = climateBake(params);
  const grid = bilinearSample(dir, bake.resolution);
  const seaRelativeHeight = bilinearScalar(bake.seaRelativeHeight, grid);
  const climate = sampleClimate(params, dir, seaRelativeHeight);
  return { ...climate, seaRelativeHeight };
}

function meanCloudCover(
  params: PlanetParams,
  direction: Vec3,
  moisture: number,
  rainfall: number,
): number {
  const latitude = Math.abs((latitudeRadians(direction) * 180) / Math.PI);
  const condensed = clamp(rainfall * 1.35 + moisture * 0.42, 0, 1);
  return clamp(condensed * windBelt(latitude) * clamp(params.cloudCoverage, 0, 1), 0, 1);
}

/** ITCZ and the mid-latitude storm track run cloudier than the horse latitudes. */
function windBelt(absLatitudeDeg: number): number {
  const itcz = 1 - smoothstep(4, 16, absLatitudeDeg);
  const horse = smoothstep(20, 28, absLatitudeDeg) * (1 - smoothstep(36, 46, absLatitudeDeg));
  const track = smoothstep(42, 55, absLatitudeDeg) * (1 - smoothstep(68, 78, absLatitudeDeg));
  return clamp(0.62 + 0.5 * itcz - 0.48 * horse + 0.38 * track, 0.2, 1.25);
}

function stormAmount(params: PlanetParams, dir: Vec3, time: number, wind: Vec3): number {
  const drift = time * STORM_DRIFT_PER_SECOND * Math.max(params.windStrength, 0);
  const n = fbm(
    params.seed + 17,
    dir.x * STORM_FREQUENCY + wind.x * drift,
    dir.y * STORM_FREQUENCY + wind.y * drift,
    dir.z * STORM_FREQUENCY + wind.z * drift,
    { octaves: 3, frequency: 1, lacunarity: 2, gain: 0.5 },
  );
  const unitNoise = n * 0.5 + 0.5;
  const freq = clamp(params.stormFrequency, 0, 2);
  const threshold = 0.82 - 0.2 * freq;
  return smoothstep(threshold, threshold + 0.2, unitNoise) * smoothstep(0, 0.25, freq);
}

function windMetersPerSecond(params: PlanetParams, wind: Vec3, storm: number): number {
  const magnitude = Math.hypot(wind.x, wind.y, wind.z);
  if (magnitude < 1e-4) return 0;
  const base = 3.2 + 7.4 * clamp(params.windStrength, 0, 2);
  return base * (0.82 + 0.18 * Math.min(magnitude, 1)) * (1 + storm * 1.25);
}

function steeredWind(dir: Vec3, wind: Vec3, storm: number): Vec3 {
  const magnitude = Math.hypot(wind.x, wind.y, wind.z);
  if (magnitude < 1e-4) return { x: 0, y: 0, z: 0 };
  const sideways = cross(dir, wind);
  const mixed = {
    x: wind.x + sideways.x * storm * 0.18,
    y: wind.y + sideways.y * storm * 0.18,
    z: wind.z + sideways.z * storm * 0.18,
  };
  const length = Math.hypot(mixed.x, mixed.y, mixed.z);
  if (length < 1e-6) return { x: 0, y: 0, z: 0 };
  return { x: mixed.x / length, y: mixed.y / length, z: mixed.z / length };
}

function auroraAmount(params: PlanetParams, dir: Vec3): number {
  const field = clamp(params.magneticField, 0, 2) * clamp(params.auroraStrength, 0, 2);
  if (field <= 0) return 0;
  const pole = magneticPole(params);
  const align = Math.max(dot(dir, pole), -dot(dir, pole));
  const cap = smoothstep(0.72, 0.93, align);
  return clamp(cap * field * 0.55 * Math.min(params.atmosphereDensity, 1.5), 0, 1);
}

function weatherGain(intensity: number): number {
  const amount = clamp(intensity, 0, 2);
  if (amount <= 1) return amount;
  return 1 + (amount - 1) * 0.4;
}

function frozenTime(params: PlanetParams, timeSeconds: number): number {
  if (params.weatherFrozen >= 0.5 || !Number.isFinite(timeSeconds)) return 0;
  return timeSeconds;
}

function fieldKey(params: PlanetParams): string {
  let key = String(params.version);
  for (const meta of PLANET_PARAM_REGISTRY) {
    if (isWeatherVisualParam(meta.key)) continue;
    key += `\0${params[meta.key]}`;
  }
  return key;
}

function byte(value: number): number {
  return Math.round(clamp(value, 0, 1) * 255);
}

function unit(direction: Vec3): Vec3 {
  const magnitude = Math.hypot(direction.x, direction.y, direction.z);
  if (!Number.isFinite(magnitude) || magnitude === 0) {
    throw new Error("direction must be a finite non-zero vector");
  }
  return {
    x: direction.x / magnitude,
    y: direction.y / magnitude,
    z: direction.z / magnitude,
  };
}
