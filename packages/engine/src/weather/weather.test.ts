import { describe, expect, it } from "vitest";
import { biomeIndex } from "../data/biomes";
import { climateBake, sampleClimate } from "../climate/bake";
import { bilinearSample, bilinearScalar } from "../climate/grid";
import type { Vec3 } from "../noise/domainWarp";
import { defaultPlanetParams, type PlanetParams } from "../params";
import { applyPlanetPreset, planetPreset } from "../presets";
import {
  PRECIP_RAIN,
  PRECIP_SNOW,
  RAIN_TEMPERATURE_C,
  SNOW_TEMPERATURE_C,
  TROPICAL_TEMPERATURE_C,
  magneticPole,
  sampleWeather,
  weatherCloudField,
  type WeatherState,
} from "./weather";

const FIELDS = [
  "rain",
  "snow",
  "intensity",
  "cloudCover",
  "fog",
  "dust",
  "haze",
  "storm",
  "lightning",
  "aurora",
  "windX",
  "windY",
  "windZ",
] as const satisfies readonly (keyof WeatherState)[];

function grid(rows: number, cols: number): Vec3[] {
  const directions: Vec3[] = [];
  for (let j = 1; j < rows; j++) {
    const phi = (j / rows) * Math.PI;
    const y = Math.cos(phi);
    const ring = Math.sin(phi);
    for (let i = 0; i < cols; i++) {
      const theta = (i / cols) * Math.PI * 2;
      directions.push({ x: ring * Math.cos(theta), y, z: ring * Math.sin(theta) });
    }
  }
  return directions;
}

function climateAt(params: PlanetParams, direction: Vec3) {
  const bake = climateBake(params);
  const sample = bilinearSample(direction, bake.resolution);
  const seaRelativeHeight = bilinearScalar(bake.seaRelativeHeight, sample);
  return { ...sampleClimate(params, direction, seaRelativeHeight), seaRelativeHeight };
}

function present(weather: WeatherState | null): WeatherState {
  if (!weather) throw new Error("expected a weather state");
  return weather;
}

function maxDelta(a: WeatherState, b: WeatherState): number {
  let max = 0;
  for (const key of FIELDS) max = Math.max(max, Math.abs(a[key] - b[key]));
  return max;
}

function rotateY(direction: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return {
    x: direction.x * c - direction.z * s,
    y: direction.y,
    z: direction.x * s + direction.z * c,
  };
}

describe("weather", () => {
  const dir = { x: 0.35, y: 0.4, z: 0.85 };

  it("is a pure function of params, direction, and time", () => {
    const params = defaultPlanetParams();
    const first = sampleWeather(params, dir, 1_250);
    const other = sampleWeather({ ...params, seed: 9 }, { x: 0, y: 1, z: 0 }, 0);
    const second = sampleWeather(params, dir, 1_250);
    expect(other).not.toBeNull();
    expect(second).toEqual(first);
    expect(sampleWeather({ ...params, seed: 4 }, dir, 1_250)).not.toEqual(first);
  });

  it("returns null on an airless body", () => {
    const airless = { ...defaultPlanetParams(), atmosphereDensity: 0 };
    expect(sampleWeather(airless, dir, 40)).toBeNull();
    const moon = planetPreset("moon");
    if (!moon) throw new Error("missing moon preset");
    expect(sampleWeather(applyPlanetPreset(defaultPlanetParams(), moon), dir, 40)).toBeNull();
  });

  it("gates rain and snow on temperature, including the tropics", () => {
    const params = defaultPlanetParams();
    const cold = { ...params, temperatureOffset: -40 };
    const hot = { ...params, temperatureOffset: 28 };
    let warmRain = 0;
    let coldSnow = 0;
    let tropical = 0;
    for (const sampleDir of grid(10, 20)) {
      for (const planet of [params, cold, hot]) {
        const weather = present(sampleWeather(planet, sampleDir, 500));
        const climate = climateAt(planet, sampleDir);
        if (climate.temperature <= SNOW_TEMPERATURE_C) expect(weather.rain).toBe(0);
        if (climate.temperature >= RAIN_TEMPERATURE_C) {
          expect(weather.snow).toBe(0);
          if (weather.rain > 0.03) expect(weather.precipitation).toBe(PRECIP_RAIN);
        }
        if (climate.temperature >= TROPICAL_TEMPERATURE_C) {
          tropical += 1;
          expect(weather.snow).toBe(0);
          expect(weather.precipitation).not.toBe(PRECIP_SNOW);
        }
        if (
          climate.biomeId === biomeIndex("tropical_rainforest") ||
          climate.biomeId === biomeIndex("savanna")
        ) {
          expect(weather.snow).toBe(0);
        }
        if (climate.biomeId === biomeIndex("ice_cap")) {
          expect(weather.rain).toBe(0);
          expect(weather.dust).toBe(0);
        }
      }
      const warm = present(sampleWeather(hot, sampleDir, 500));
      const climate = climateAt(hot, sampleDir);
      if (climate.temperature >= TROPICAL_TEMPERATURE_C && climate.moisture > 0.5) {
        warmRain = Math.max(warmRain, warm.rain);
      }
      const frozen = present(sampleWeather(cold, sampleDir, 500));
      const coldClimate = climateAt(cold, sampleDir);
      if (coldClimate.temperature <= SNOW_TEMPERATURE_C && coldClimate.moisture > 0.15) {
        coldSnow = Math.max(coldSnow, frozen.snow);
      }
    }
    expect(tropical).toBeGreaterThan(0);
    expect(warmRain).toBeGreaterThan(0.15);
    expect(coldSnow).toBeGreaterThan(0.15);
  });

  it("keeps deserts dry and dusty, coasts foggier, and poles snowy", () => {
    const params = { ...defaultPlanetParams(), stormFrequency: 1.4, weatherIntensity: 1.2 };
    let desertDust = 0;
    let desertRain = 0;
    let deserts = 0;
    let coastFog = 0;
    let coastCount = 0;
    let inlandFog = 0;
    let inlandCount = 0;
    let polarSnow = 0;
    const shore = params.radius * 0.12;
    for (const sampleDir of grid(12, 24)) {
      const weather = present(sampleWeather(params, sampleDir, 800));
      const climate = climateAt(params, sampleDir);
      if (climate.biomeId === biomeIndex("desert") && climate.temperature > 18) {
        deserts += 1;
        desertDust = Math.max(desertDust, weather.dust);
        desertRain = Math.max(desertRain, weather.rain);
        expect(weather.snow).toBe(0);
        expect(weather.rain).toBeLessThan(0.08);
      }
      if (climate.biomeId === biomeIndex("ocean")) expect(weather.dust).toBeLessThan(0.05);
      if (climate.biomeId === biomeIndex("tropical_rainforest")) {
        expect(weather.snow).toBe(0);
        expect(weather.dust).toBeLessThan(0.05);
      }
      const land = climate.seaRelativeHeight > 0 && climate.temperature < 28;
      if (land && climate.moisture > 0.35 && climate.oceanDistance < shore) {
        coastFog += weather.fog;
        coastCount += 1;
      }
      if (land && climate.oceanDistance > params.radius * 0.18) {
        inlandFog += weather.fog;
        inlandCount += 1;
      }
      if (climate.temperature < -8) polarSnow = Math.max(polarSnow, weather.snow);
    }
    expect(deserts).toBeGreaterThan(0);
    expect(desertDust).toBeGreaterThan(0.2);
    expect(desertRain).toBeLessThan(0.08);
    expect(coastCount).toBeGreaterThan(2);
    expect(inlandCount).toBeGreaterThan(2);
    expect(coastFog / coastCount).toBeGreaterThan(inlandFog / inlandCount + 0.05);
    expect(polarSnow).toBeGreaterThan(0.2);
  });

  it("is continuous in space and time", () => {
    const params = defaultPlanetParams();
    const origin = { x: 0.62, y: 0.28, z: 0.45 };
    let previous = present(sampleWeather(params, origin, 0));
    let timeJump = 0;
    let windJump = 0;
    for (let step = 1; step <= 40; step++) {
      const next = present(sampleWeather(params, origin, step * 5));
      timeJump = Math.max(timeJump, maxDelta(previous, next));
      windJump = Math.max(windJump, Math.abs(previous.windSpeed - next.windSpeed));
      previous = next;
    }
    expect(timeJump).toBeLessThan(0.2);
    expect(windJump).toBeLessThan(2.5);

    previous = present(sampleWeather(params, origin, 600));
    let spaceJump = 0;
    let spaceWind = 0;
    let walked = origin;
    for (let step = 0; step < 16; step++) {
      walked = rotateY(walked, 0.008);
      const next = present(sampleWeather(params, walked, 600));
      spaceJump = Math.max(spaceJump, maxDelta(previous, next));
      spaceWind = Math.max(spaceWind, Math.abs(previous.windSpeed - next.windSpeed));
      previous = next;
    }
    expect(spaceJump).toBeLessThan(0.2);
    expect(spaceWind).toBeLessThan(2.5);
  });

  it("freezes the clock and drops the field when intensity is zero", () => {
    const params = { ...defaultPlanetParams(), stormFrequency: 2, weatherIntensity: 1.4 };
    const calm = { ...params, weatherIntensity: 0 };
    const held = { ...params, weatherFrozen: 1 };
    let moved = false;
    for (const sampleDir of grid(6, 12)) {
      const start = present(sampleWeather(params, sampleDir, 0));
      const later = present(sampleWeather(params, sampleDir, 5_000));
      if (Math.abs(start.storm - later.storm) > 0.05) moved = true;
      expect(sampleWeather(held, sampleDir, 0)).toEqual(sampleWeather(held, sampleDir, 80_000));
      const clear = present(sampleWeather(calm, sampleDir, 5_000));
      expect(clear.rain).toBe(0);
      expect(clear.snow).toBe(0);
      expect(clear.dust).toBe(0);
      expect(clear.fog).toBe(0);
      expect(clear.storm).toBe(0);
      expect(clear.lightning).toBe(0);
    }
    expect(moved).toBe(true);
  });

  it("puts aurora on the magnetic poles and nowhere without a field", () => {
    const params = defaultPlanetParams();
    const pole = magneticPole(params);
    const equator = { x: 1, y: 0, z: 0 };
    const lit = present(sampleWeather(params, pole, 0));
    const mid = present(sampleWeather(params, equator, 0));
    expect(lit.aurora).toBeGreaterThan(0.4);
    expect(lit.aurora).toBeGreaterThan(mid.aurora + 0.3);
    const dead = { ...params, magneticField: 0 };
    for (const sampleDir of [pole, equator, { x: 0, y: -1, z: 0 }]) {
      expect(present(sampleWeather(dead, sampleDir, 0)).aurora).toBe(0);
    }
    expect(present(sampleWeather({ ...params, auroraStrength: 0 }, pole, 0)).aurora).toBe(0);
  });

  it("bakes a cloud field from moisture without rebuilding it for weather sliders", () => {
    const params = defaultPlanetParams();
    const field = weatherCloudField(params);
    expect(field.width).toBe(64);
    expect(field.height).toBe(32);
    expect(weatherCloudField(params)).toBe(field);
    expect(weatherCloudField({ ...params, weatherIntensity: 0.2, weatherFrozen: 1 })).toBe(field);
    const climate = climateBake(params);
    expect(climateBake({ ...params, stormFrequency: 1.5, auroraStrength: 0 }).moisture).toBe(
      climate.moisture,
    );
    let wet = 0;
    let dry = 255;
    for (let i = 0; i < field.rgba.length; i += 4) {
      const cover = field.rgba[i] ?? 0;
      const moisture = field.rgba[i + 1] ?? 0;
      if (moisture > 180) wet = Math.max(wet, cover);
      if (moisture < 40) dry = Math.min(dry, cover);
    }
    expect(wet).toBeGreaterThan(dry + 20);
  });

  it("rejects a zero direction", () => {
    expect(() => sampleWeather(defaultPlanetParams(), { x: 0, y: 0, z: 0 }, 0)).toThrow(
      /direction/,
    );
  });
});
