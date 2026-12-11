import { BIOMES } from "./data/biomes";
import {
  MATERIAL_ICE,
  MATERIAL_SALT,
  MATERIAL_SAND,
  MATERIAL_STRATIFIED,
  MATERIALS,
} from "./data/materials";
import type { PlanetParams } from "./params";
import type { PlanetSample } from "./sample";
import { reliefScale } from "./relief";
import { CONTINENT_SHELF_M, OCEAN_BASIN_M, tectonicActivity } from "./tectonics/fields";
import { BoundaryKind, CrustKind } from "./tectonics/plates";
import { clamp, smoothstep } from "./vec3";

export interface DebugChannelMeta {
  id: string;
  label: string;
  /**
   * Terrain is lit so the relief reads. Data channels are unlit so shading
   * does not hide the ramp.
   */
  lit: boolean;
}

/**
 * Named color outputs. `terrain` is the shaded height coloring; `height` and
 * `slope` are the Phase 1 data channels. The explorer builds its dropdown from this list.
 */
export const DEBUG_CHANNEL_REGISTRY = [
  { id: "terrain", label: "Terrain", lit: true },
  { id: "height", label: "Height", lit: false },
  { id: "slope", label: "Slope", lit: false },
  { id: "lod", label: "LOD", lit: false },
  { id: "temperature", label: "Temperature", lit: false },
  { id: "moisture", label: "Moisture", lit: false },
  { id: "wind", label: "Wind", lit: false },
  { id: "rainfall", label: "Rainfall", lit: false },
  { id: "biome", label: "Biome", lit: false },
  { id: "material", label: "Material", lit: false },
  { id: "plate", label: "Plates", lit: false },
  { id: "boundary", label: "Boundaries", lit: false },
  { id: "uplift", label: "Uplift", lit: false },
  { id: "crust", label: "Crust", lit: false },
  { id: "hotspot", label: "Hotspots", lit: false },
  { id: "craters", label: "Craters", lit: false },
  { id: "volcanoes", label: "Volcanoes", lit: false },
  { id: "canyons", label: "Canyons", lit: false },
  { id: "dunes", label: "Dunes", lit: false },
  { id: "salt", label: "Salt flats", lit: false },
  { id: "flow", label: "Flow", lit: false },
  { id: "accumulation", label: "Accumulation", lit: false },
  { id: "rivers", label: "Rivers", lit: false },
  { id: "lakes", label: "Lakes", lit: false },
  { id: "glaciers", label: "Glaciers", lit: false },
] as const satisfies readonly DebugChannelMeta[];

export type DebugChannelId = (typeof DEBUG_CHANNEL_REGISTRY)[number]["id"];

const META_BY_ID = new Map<DebugChannelId, DebugChannelMeta>(
  DEBUG_CHANNEL_REGISTRY.map((channel) => [channel.id, channel]),
);

export function isDebugChannelId(id: string): id is DebugChannelId {
  return META_BY_ID.has(id as DebugChannelId);
}

export function debugChannelMeta(id: DebugChannelId): DebugChannelMeta {
  const meta = META_BY_ID.get(id);
  if (!meta) {
    throw new Error(`Unknown debug channel "${id}"`);
  }
  return meta;
}

type Rgb = readonly [number, number, number];

const OCEAN_DEEP: Rgb = [0.03, 0.12, 0.28];
const OCEAN_SHALLOW: Rgb = [0.16, 0.48, 0.62];
const SHORE: Rgb = [0.84, 0.76, 0.52];
const LAND: Rgb = [0.22, 0.46, 0.22];
const HIGHLAND: Rgb = [0.4, 0.34, 0.24];
const SNOW: Rgb = [0.93, 0.94, 0.95];
const ROCK: Rgb = [0.45, 0.4, 0.36];

const HEIGHT_LOW: Rgb = [0.04, 0.08, 0.38];
const HEIGHT_MID: Rgb = [0.1, 0.72, 0.48];
const HEIGHT_HIGH: Rgb = [0.96, 0.72, 0.18];

const SLOPE_FLAT: Rgb = [0.08, 0.05, 0.16];
const SLOPE_STEEP: Rgb = [0.98, 0.82, 0.2];

/** Distinct enough that neighboring levels read as different patches. */
const LOD_PALETTE: readonly Rgb[] = [
  [0.86, 0.28, 0.24],
  [0.92, 0.58, 0.16],
  [0.93, 0.84, 0.28],
  [0.42, 0.74, 0.32],
  [0.22, 0.7, 0.7],
  [0.28, 0.46, 0.9],
  [0.56, 0.36, 0.86],
  [0.86, 0.4, 0.68],
];

/**
 * Shore width is the smaller of a radius fraction and a slice of the relief.
 * A fixed meter beach disappears from orbit; a large fraction of the amplitude
 * turns most low land into beach.
 */
const SHORE_RADIUS_FRACTION = 0.005;
const SHORE_AMPLITUDE_FRACTION = 0.08;

/** Slopes of a few degrees are typical at the default amplitude. This maps them across the ramp. */
const SLOPE_RAMP_RADIANS = 0.2;

/**
 * Rock starts around 16° and fully replaces the ground color by about 41°.
 * The terrain shader uses the same window so the lit view matches this helper.
 */
const SLOPE_ROCK_START = 0.28;
const SLOPE_ROCK_END = 0.72;

function lerp(a: Rgb, b: Rgb, t: number): Rgb {
  const u = clamp(t, 0, 1);
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

function terrainColor(params: PlanetParams, sample: PlanetSample, slope: number): Rgb {
  const shoreWidth = Math.max(
    Math.min(params.radius * SHORE_RADIUS_FRACTION, params.amplitude * SHORE_AMPLITUDE_FRACTION),
    1,
  );
  if (sample.materialId === MATERIAL_ICE && sample.seaRelativeHeight >= 0) {
    return [0.82, 0.91, 0.96];
  }
  if (sample.materialId === MATERIAL_SALT && sample.seaRelativeHeight >= 0) {
    return [0.94, 0.95, 0.92];
  }
  if (sample.materialId === MATERIAL_SAND && sample.seaRelativeHeight >= 0) {
    return [0.84, 0.7, 0.42];
  }
  if (sample.materialId === MATERIAL_STRATIFIED && sample.seaRelativeHeight >= 0) {
    // Same beds as the lit shader, so a canyon wall is not one sandstone swatch.
    const bands = stratumColor(sample.seaRelativeHeight);
    const shade = smoothstep(SLOPE_ROCK_START, SLOPE_ROCK_END, slope) * 0.16;
    return [bands[0] * (1 - shade), bands[1] * (1 - shade), bands[2] * (1 - shade)];
  }
  if (sample.seaRelativeHeight < 0) {
    const activity = tectonicActivity(params);
    const oceanSpan = Math.max(
      OCEAN_BASIN_M + Math.max(0, params.riftDepth) * activity,
      Math.abs(params.amplitude),
      1,
    );
    const depth = clamp(-sample.seaRelativeHeight / oceanSpan, 0, 1);
    return lerp(OCEAN_SHALLOW, OCEAN_DEEP, depth);
  }
  if (sample.seaRelativeHeight < shoreWidth) {
    return SHORE;
  }
  const activity = tectonicActivity(params);
  // Shelf plus the relief slider, so a mid-elevation continent is not already snow.
  const landSpan = Math.max(
    (CONTINENT_SHELF_M +
      Math.max(0, params.mountainHeight) * activity +
      Math.abs(params.amplitude)) *
      reliefScale(params.radius),
    1,
  );
  const t = clamp((sample.seaRelativeHeight - shoreWidth) / landSpan, 0, 1);
  const ground =
    t < 0.45 ? lerp(LAND, HIGHLAND, t / 0.45) : lerp(HIGHLAND, SNOW, (t - 0.45) / 0.55);
  // Steep faces shed the biome tint. Beaches and ocean stay put so a cliff
  // at the waterline does not turn the shallows into rock.
  return lerp(ground, ROCK, smoothstep(SLOPE_ROCK_START, SLOPE_ROCK_END, slope));
}

function heightColor(params: PlanetParams, sample: PlanetSample): Rgb {
  const span = Math.max(params.amplitude, 1);
  // Layered noise rarely reaches the full amplitude, so stretch the mid-range
  // or the debug view collapses to one tint.
  const centered = clamp((sample.seaRelativeHeight / span) * 1.8, -1, 1);
  const t = (centered + 1) / 2;
  if (t < 0.5) return lerp(HEIGHT_LOW, HEIGHT_MID, t / 0.5);
  return lerp(HEIGHT_MID, HEIGHT_HIGH, (t - 0.5) / 0.5);
}

function hsl(hue: number, saturation: number, light: number): Rgb {
  const h = ((hue % 1) + 1) % 1;
  const c = (1 - Math.abs(2 * light - 1)) * saturation;
  const hp = h * 6;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const sector = Math.floor(hp);
  const rgb =
    sector === 0
      ? [c, x, 0]
      : sector === 1
        ? [x, c, 0]
        : sector === 2
          ? [0, c, x]
          : sector === 3
            ? [0, x, c]
            : sector === 4
              ? [x, 0, c]
              : [c, 0, x];
  const m = light - c / 2;
  return [(rgb[0] ?? 0) + m, (rgb[1] ?? 0) + m, (rgb[2] ?? 0) + m];
}

function plateColor(plateId: number): Rgb {
  const hue = (Math.abs(Math.trunc(plateId)) * 0.61803398875) % 1;
  return hsl(hue, 0.62, 0.52);
}

const BOUNDARY_INTERIOR: Rgb = [0.12, 0.13, 0.16];
const BOUNDARY_COLORS: Readonly<Record<number, Rgb>> = {
  [BoundaryKind.transform]: [0.93, 0.88, 0.28],
  [BoundaryKind.rift]: [0.95, 0.55, 0.16],
  [BoundaryKind.ridge]: [0.2, 0.78, 0.74],
  [BoundaryKind.collision]: [0.9, 0.28, 0.22],
  [BoundaryKind.subduction]: [0.58, 0.32, 0.86],
};

/** Bands fade out so the interior of a plate does not look like a boundary. */
const BOUNDARY_BAND_RADIANS = 0.2;

function boundaryColor(sample: PlanetSample): Rgb {
  const color = BOUNDARY_COLORS[sample.boundary] ?? BOUNDARY_INTERIOR;
  const fade = clamp(1 - sample.boundaryDistance / BOUNDARY_BAND_RADIANS, 0, 1);
  return lerp(BOUNDARY_INTERIOR, color, fade);
}

const UPLIFT_DOWN: Rgb = [0.15, 0.35, 0.85];
const UPLIFT_ZERO: Rgb = [0.18, 0.18, 0.2];
const UPLIFT_UP: Rgb = [0.92, 0.45, 0.16];

function upliftColor(params: PlanetParams, sample: PlanetSample): Rgb {
  const span = Math.max(params.mountainHeight, params.riftDepth, 1);
  const t = clamp(sample.uplift / span, -1, 1);
  if (t < 0) return lerp(UPLIFT_ZERO, UPLIFT_DOWN, -t);
  return lerp(UPLIFT_ZERO, UPLIFT_UP, t);
}

function crustColor(crust: number): Rgb {
  return crust === CrustKind.continental ? [0.74, 0.58, 0.32] : [0.1, 0.28, 0.58];
}

const HOTSPOT_BASE: Rgb = [0.05, 0.06, 0.1];
const HOTSPOT_HOT: Rgb = [1, 0.86, 0.35];

function hotspotColor(sample: PlanetSample): Rgb {
  return lerp(HOTSPOT_BASE, HOTSPOT_HOT, sample.hotspot);
}

const TEMPERATURE_COLD = -45;
const TEMPERATURE_HOT = 40;

function temperatureColor(temperature: number): Rgb {
  const t = clamp((temperature - TEMPERATURE_COLD) / (TEMPERATURE_HOT - TEMPERATURE_COLD), 0, 1);
  if (t < 0.45) return lerp([0.12, 0.28, 0.85], [0.55, 0.86, 0.9], t / 0.45);
  if (t < 0.7) return lerp([0.55, 0.86, 0.9], [0.95, 0.82, 0.28], (t - 0.45) / 0.25);
  return lerp([0.95, 0.82, 0.28], [0.85, 0.18, 0.12], (t - 0.7) / 0.3);
}

function moistureColor(moisture: number): Rgb {
  const t = clamp(moisture, 0, 1);
  if (t < 0.5) return lerp([0.55, 0.38, 0.18], [0.2, 0.55, 0.32], t / 0.5);
  return lerp([0.2, 0.55, 0.32], [0.1, 0.28, 0.72], (t - 0.5) / 0.5);
}

function windColor(sample: PlanetSample): Rgb {
  const magnitude = Math.hypot(sample.windX, sample.windY, sample.windZ);
  if (magnitude < 1e-4) return [0.12, 0.12, 0.16];
  return [
    (sample.windX / magnitude) * 0.5 + 0.5,
    (sample.windY / magnitude) * 0.5 + 0.5,
    (sample.windZ / magnitude) * 0.5 + 0.5,
  ];
}

function rainfallColor(rainfall: number): Rgb {
  const t = clamp(rainfall / 0.35, 0, 1);
  return lerp([0.08, 0.06, 0.08], [0.15, 0.75, 0.92], t);
}

function biomeColor(sample: PlanetSample): Rgb {
  const primary = BIOMES[sample.biomeId] ?? BIOMES[0];
  const secondary = BIOMES[sample.secondaryBiomeId] ?? primary;
  const weight = sample.biomeWeight;
  return lerp(secondary.color, primary.color, weight);
}

/** 64 m beds. Keep the colors and the period in step with `stratumBands` in the terrain shader. */
function stratumColor(seaHeight: number): Rgb {
  const period = 64;
  const wrapped = ((seaHeight % period) + period) % period;
  const t = wrapped / period;
  const shale: Rgb = [0.4, 0.18, 0.13];
  const sand: Rgb = [0.86, 0.64, 0.38];
  const rust: Rgb = [0.64, 0.34, 0.18];
  const lime: Rgb = [0.78, 0.73, 0.6];
  const bed = (t * 4) % 1;
  const f = smoothstep(0.55, 0.95, bed);
  if (t < 0.25) return lerp(sand, rust, f);
  if (t < 0.5) return lerp(rust, lime, f);
  if (t < 0.75) return lerp(lime, shale, f);
  return lerp(shale, sand, f);
}

function materialColor(sample: PlanetSample): Rgb {
  if (sample.materialId === MATERIAL_STRATIFIED) return stratumColor(sample.seaRelativeHeight);
  const index = sample.materialId;
  return MATERIALS.find((material) => material.index === index)?.color ?? MATERIALS[0].color;
}

function slopeColor(slope: number): Rgb {
  return lerp(SLOPE_FLAT, SLOPE_STEEP, slope / SLOPE_RAMP_RADIANS);
}

const CRATER_NONE: Rgb = [0.07, 0.08, 0.1];
const CRATER_EJECTA: Rgb = [0.75, 0.42, 0.18];
const CRATER_BOWL: Rgb = [0.98, 0.93, 0.72];

function craterColor(mask: number): Rgb {
  const t = clamp(mask, 0, 1);
  if (t < 0.5) return lerp(CRATER_NONE, CRATER_EJECTA, t / 0.5);
  return lerp(CRATER_EJECTA, CRATER_BOWL, (t - 0.5) / 0.5);
}

const VOLCANO_NONE: Rgb = [0.05, 0.05, 0.07];
const VOLCANO_EXTINCT: Rgb = [0.45, 0.16, 0.1];
const VOLCANO_ACTIVE: Rgb = [1, 0.78, 0.28];

/**
 * The volcano layer writes extinct cones into the low half of the shared
 * feature mask and erupting cones and flows into the high half.
 */
function volcanoColor(mask: number): Rgb {
  const t = clamp(mask, 0, 1);
  if (t < 0.02) return VOLCANO_NONE;
  if (t < 0.52) return lerp(VOLCANO_NONE, VOLCANO_EXTINCT, t / 0.52);
  return lerp([0.9, 0.32, 0.06], VOLCANO_ACTIVE, (t - 0.52) / 0.48);
}

const CANYON_NONE: Rgb = [0.06, 0.07, 0.09];
const CANYON_SHALLOW: Rgb = [0.72, 0.42, 0.2];
const CANYON_DEEP: Rgb = [0.96, 0.9, 0.52];

/** Shared feature mask. Brightness is the cut as a fraction of that canyon's depth. */
function canyonColor(mask: number): Rgb {
  const t = clamp(mask, 0, 1);
  if (t < 0.04) return lerp(CANYON_NONE, CANYON_SHALLOW, t / 0.04);
  return lerp(CANYON_SHALLOW, CANYON_DEEP, (t - 0.04) / 0.96);
}

const DUNE_NONE: Rgb = [0.1, 0.08, 0.05];
const DUNE_FIELD: Rgb = [0.72, 0.52, 0.22];
const DUNE_CREST: Rgb = [0.96, 0.84, 0.48];

/**
 * Dune coverage is the low half of the shared mask. Salt and other features
 * that write above 0.5 stay dark here.
 */
function duneColor(mask: number): Rgb {
  if (mask >= 0.5) return DUNE_NONE;
  const t = clamp(mask, 0, 0.48) / 0.48;
  if (t < 0.04) return lerp(DUNE_NONE, DUNE_FIELD, t / 0.04);
  return lerp(DUNE_FIELD, DUNE_CREST, (t - 0.04) / 0.96);
}

const SALT_NONE: Rgb = [0.08, 0.08, 0.09];
const SALT_RIM: Rgb = [0.62, 0.64, 0.6];
const SALT_BRIGHT: Rgb = [0.97, 0.98, 0.96];

/** Salt coverage is the high half of the shared mask. */
function flowColor(sample: PlanetSample): Rgb {
  const magnitude = Math.hypot(sample.flowX, sample.flowY, sample.flowZ);
  if (magnitude < 1e-4) return [0.08, 0.09, 0.12];
  return [
    (sample.flowX / magnitude) * 0.5 + 0.5,
    (sample.flowY / magnitude) * 0.5 + 0.5,
    (sample.flowZ / magnitude) * 0.5 + 0.5,
  ];
}

function accumulationColor(accumulation: number): Rgb {
  // One cell of rain is about 1e6 m². The ramp starts there so a trunk
  // reads brighter than the hillslope that feeds it.
  const t = clamp((Math.log10(Math.max(accumulation, 1)) - 6) / 3.5, 0, 1);
  if (t < 0.35) return lerp([0.05, 0.06, 0.09], [0.1, 0.35, 0.62], t / 0.35);
  return lerp([0.1, 0.35, 0.62], [0.96, 0.94, 0.72], (t - 0.35) / 0.65);
}

function riverColor(sample: PlanetSample): Rgb {
  const mask = clamp(sample.riverMask, 0, 1);
  if (mask < 0.04 && sample.delta < 0.5) return [0.07, 0.08, 0.1];
  const body = lerp([0.05, 0.16, 0.28], [0.35, 0.78, 0.92], mask);
  if (sample.delta > 0.5) return lerp(body, [0.55, 0.78, 0.62], 0.45);
  return body;
}

function lakeColor(sample: PlanetSample): Rgb {
  if (sample.lakeMask < 0.5) return [0.06, 0.07, 0.09];
  return [0.18, 0.48, 0.78];
}

function glacierColor(glacier: number): Rgb {
  const t = clamp(glacier, 0, 1);
  if (t < 0.04) return [0.07, 0.08, 0.1];
  return lerp([0.2, 0.32, 0.42], [0.9, 0.96, 1], t);
}

function saltColor(mask: number): Rgb {
  if (mask < 0.5) return SALT_NONE;
  const t = clamp((mask - 0.5) / 0.5, 0, 1);
  if (t < 0.35) return lerp(SALT_NONE, SALT_RIM, t / 0.35);
  return lerp(SALT_RIM, SALT_BRIGHT, (t - 0.35) / 0.65);
}

export function colorForChannel(
  channel: DebugChannelId,
  params: PlanetParams,
  sample: PlanetSample,
  slope: number,
  lod = 0,
): Rgb {
  switch (channel) {
    case "terrain":
      return terrainColor(params, sample, slope);
    case "height":
      return heightColor(params, sample);
    case "slope":
      return slopeColor(slope);
    case "lod":
      return LOD_PALETTE[Math.abs(Math.trunc(lod)) % LOD_PALETTE.length] ?? LOD_PALETTE[0];
    case "temperature":
      return temperatureColor(sample.temperature);
    case "moisture":
      return moistureColor(sample.moisture);
    case "wind":
      return windColor(sample);
    case "rainfall":
      return rainfallColor(sample.rainfall);
    case "biome":
      return biomeColor(sample);
    case "material":
      return materialColor(sample);
    case "plate":
      return plateColor(sample.plateId);
    case "boundary":
      return boundaryColor(sample);
    case "uplift":
      return upliftColor(params, sample);
    case "crust":
      return crustColor(sample.crust);
    case "hotspot":
      return hotspotColor(sample);
    case "craters":
      return craterColor(sample.featureMask);
    case "volcanoes":
      return volcanoColor(sample.featureMask);
    case "canyons":
      return canyonColor(sample.featureMask);
    case "dunes":
      return duneColor(sample.featureMask);
    case "salt":
      return saltColor(sample.featureMask);
    case "flow":
      return flowColor(sample);
    case "accumulation":
      return accumulationColor(sample.accumulation);
    case "rivers":
      return riverColor(sample);
    case "lakes":
      return lakeColor(sample);
    case "glaciers":
      return glacierColor(sample.glacier);
    default: {
      const unknown: never = channel;
      throw new Error(`Unknown debug channel "${String(unknown)}"`);
    }
  }
}
