import { climateBake } from "../climate/bake";
import { MATERIAL_ICE, MATERIAL_LAVA } from "../data/materials";
import {
  bilinearSample,
  bilinearScalar,
  cellAtDirection,
  climateCellCount,
  climateCellDirection,
} from "../climate/grid";
import { seaLevelTemperatureC, surfaceTemperatureC } from "../climate/temperature";
import { simplex3 } from "../noise";
import type { Vec3 } from "../noise/domainWarp";
import { PLANET_PARAM_REGISTRY, type PlanetParams } from "../params";
import { effectiveSeaLevel, reliefScale } from "../relief";
import { terrainHeight } from "../terrain";
import { getGlobalBake } from "../tectonics/bake";
import { add, angularDistance, clamp, cross, dot, normalize, scale, sub } from "../vec3";
import { HYDRO_NEIGHBOR_SLOTS } from "./neighbors";
import { glacierFraction, simulateHydrology } from "./simulate";
import type { HydroGrid } from "./simulate";

/**
 * Cells along one edge of a cube face. Coarse next to a ground-level chunk.
 * Valleys and meanders below this spacing are applied when a vertex is sampled.
 */
export const HYDRO_RESOLUTION = 64;

export interface HydrologySample {
  /** Meters removed from the baked macro height. Detail noise is added after this. */
  carve: number;
  riverMask: number;
  riverWidth: number;
  flowX: number;
  flowY: number;
  flowZ: number;
  accumulation: number;
  lakeMask: number;
  /** Absolute lake surface, meters. 0 when this point is not in a drawn lake. */
  lakeLevel: number;
  glacier: number;
  delta: number;
  /** Absolute inland water surface in tectonic meters. NaN on dry land and under the ocean. */
  waterLevel: number;
  /**
   * River water above the rendered bed, in meters. 0 off a channel.
   * The absolute `waterLevel` is the tectonic thalweg; detail noise is added
   * later, so the mesh uses this thickness on the final height instead.
   */
  clearance: number;
}

export interface HydrologyBake {
  readonly resolution: number;
  readonly grid: HydroGrid;
  readonly direction: Float32Array;
  /** Tectonic shelf the rivers drain, before layered terrain and feature stamps. */
  readonly macroHeight: Float32Array;
  readonly radius: number;
  readonly seaLevel: number;
  readonly seed: number;
  /** Milliseconds to fill this bake, including the climate sample it reads. */
  readonly buildMs: number;
}

const EMPTY_SAMPLE: HydrologySample = {
  carve: 0,
  riverMask: 0,
  riverWidth: 0,
  flowX: 0,
  flowY: 0,
  flowZ: 0,
  accumulation: 0,
  lakeMask: 0,
  lakeLevel: 0,
  glacier: 0,
  delta: 0,
  waterLevel: Number.NaN,
  clearance: 0,
};

const CACHE_LIMIT = 4;
const cache = new Map<string, HydrologyBake>();

/** Glacier ice replaces the rock unless the vertex is erupting lava. */
export function iceMaterial(
  materialId: number,
  glacier: number,
  seaRelativeHeight: number,
): number {
  if (glacier >= 0.62 && seaRelativeHeight > 0 && materialId !== MATERIAL_LAVA) return MATERIAL_ICE;
  return materialId;
}

export function riversActive(params: PlanetParams): boolean {
  return params.atmosphereDensity > 0 && params.riverDensity > 0;
}

/** Ice coverage from the climate bake. Independent of the river network. */
export function sampleGlacier(
  params: PlanetParams,
  direction: Vec3,
  seaRelativeHeight: number,
  moisture: number,
): number {
  if (!(params.glacierExtent > 0) || params.atmosphereDensity <= 0) return 0;
  const shift = (params.glacierExtent - 1) * 14;
  const temperature = surfaceTemperatureC(
    seaLevelTemperatureC(params, direction),
    seaRelativeHeight,
  );
  return glacierFraction(temperature, moisture, shift);
}

export function createHydrologyBake(params: PlanetParams): HydrologyBake {
  const started = performance.now();
  const resolution = HYDRO_RESOLUTION;
  const count = climateCellCount(resolution);
  const plates = getGlobalBake(params);
  const climate = climateBake(params);
  const vertical = reliefScale(params.radius);
  const sea = effectiveSeaLevel(params);
  const height = new Float32Array(count);
  const surface = new Float32Array(count);
  const rainfall = new Float32Array(count);
  const moisture = new Float32Array(count);
  const temperature = new Float32Array(count);
  const direction = new Float32Array(count * 3);
  for (let index = 0; index < count; index++) {
    const dir = climateCellDirection(index, resolution);
    const offset = index * 3;
    direction[offset] = dir.x;
    direction[offset + 1] = dir.y;
    direction[offset + 2] = dir.z;
    const macro = plates.sample(dir).height * vertical;
    // Rivers stay on the shelf. The shelf is smooth enough to gather a
    // catchment. Lakes also have to be holes in the terrain the mesh draws,
    // or a shelf pit is water on a mountain.
    height[index] = macro;
    surface[index] = macro + terrainHeight(params, dir);
    const sample = bilinearSample(dir, climate.resolution);
    rainfall[index] = Math.max(0, bilinearScalar(climate.rainfall, sample));
    moisture[index] = clamp(bilinearScalar(climate.moisture, sample), 0, 1);
    const seaTemperature = seaLevelTemperatureC(params, dir);
    temperature[index] = surfaceTemperatureC(seaTemperature, macro - sea);
  }
  const grid = simulateHydrology({
    resolution,
    height,
    surface,
    rainfall,
    temperature,
    moisture,
    seaLevel: sea,
    radius: params.radius,
    riverDensity: params.riverDensity,
    rainfallScale: params.rainfallScale,
    lakeSizeThreshold: params.lakeSizeThreshold,
    carvingStrength: params.carvingStrength * vertical,
    glacierExtent: params.glacierExtent,
  });
  return {
    resolution,
    grid,
    direction,
    macroHeight: height,
    radius: params.radius,
    seaLevel: sea,
    seed: params.seed,
    buildMs: performance.now() - started,
  };
}

export function hydrologyBake(params: PlanetParams): HydrologyBake {
  const key = hydroKey(params);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const baked = createHydrologyBake(params);
  cache.set(key, baked);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return baked;
}

export function sampleHydrology(params: PlanetParams, dir: Vec3): HydrologySample {
  if (!riversActive(params)) return EMPTY_SAMPLE;
  return sampleBake(hydrologyBake(params), dir);
}

function hydroKey(params: PlanetParams): string {
  let key = "hydro";
  for (const meta of PLANET_PARAM_REGISTRY) key += `\0${params[meta.key]}`;
  return key;
}

function sampleBake(bake: HydrologyBake, dir: Vec3): HydrologySample {
  const direction = normalize(dir);
  const grid = bake.grid;
  const index = cellAtDirection(direction, bake.resolution);
  let best = Number.POSITIVE_INFINITY;
  let carve = 0;
  let riverMask = 0;
  let riverWidth = 0;
  let delta = 0;
  let waterLevel = Number.NaN;
  let clearance = 0;
  let flow = flowVector(bake, index);

  const consider = (cell: number) => {
    if (cell < 0) return;
    const width = grid.width[cell] ?? 0;
    if (!(width > 1)) return;
    const next = grid.flow[cell] ?? -1;
    const from = readDirection(bake.direction, cell);
    const to = next >= 0 ? readDirection(bake.direction, next) : from;
    const hit = distanceToSegment(direction, from, to);
    const ice = grid.glacier[cell] ?? 0;
    const half = (width * (1 + 0.75 * ice) * 0.5) / Math.max(bake.radius, 1);
    if (!(half > 0)) return;
    const cellAngle = grid.cellSize / Math.max(bake.radius, 1);
    const shifted = Math.abs(hit.signed - meander(hit.closest, bake.seed, cellAngle));
    const t = shifted / half;
    // Farther than the valley shoulder. Keep the cell's drainage direction.
    if (t >= 1.25 || t >= best) return;
    best = t;
    const exponent = 2 + 4 * ice;
    const profile = t >= 1 ? 0 : 1 - t ** exponent;
    const depth = grid.depth[cell] ?? 0;
    carve = depth * profile;
    riverMask = t >= 1 ? 0 : 1 - smooth(0.18, 1, t);
    riverWidth = width;
    delta = grid.delta[cell] ?? 0;
    flow = hit.flow;
    const macroA = bake.macroHeight[cell] ?? 0;
    const macroB = next >= 0 ? (bake.macroHeight[next] ?? macroA) : macroA;
    const depthB = next >= 0 ? (grid.depth[next] ?? depth) : depth;
    const bed = macroA + (macroB - macroA) * hit.along - (depth + (depthB - depth) * hit.along);
    // A few meters of water. The tectonic bed is only the reference; the
    // rendered surface sits this far above the final terrain.
    clearance = Math.min(4, Math.max(depth, 1.5) * 0.2);
    waterLevel = bed + clearance;
  };

  consider(index);
  const base = index * HYDRO_NEIGHBOR_SLOTS;
  for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
    consider(grid.neighbors[base + slot] ?? -1);
  }

  let lakeMask = 0;
  let lakeLevel = 0;
  if (grid.renderLake[index]) {
    lakeMask = 1;
    lakeLevel = grid.lakeLevel[index] ?? 0;
    // The spill is what fills the basin. A channel thickness would sit on
    // the floor instead of up at that surface.
    clearance = 0;
    if (lakeLevel > bake.seaLevel + 1) waterLevel = lakeLevel;
    else waterLevel = Number.NaN;
  } else if (!(best < 0.42) || !(waterLevel > bake.seaLevel + 1)) {
    // The valley is wider than the water. Only the inner channel is wet;
    // the shoulders stay carved ground so a quad cannot stretch to the sea.
    waterLevel = Number.NaN;
    clearance = 0;
  }
  if (best >= 1) {
    carve = 0;
    riverMask = 0;
  }

  return {
    carve,
    riverMask,
    riverWidth,
    flowX: flow.x,
    flowY: flow.y,
    flowZ: flow.z,
    accumulation: grid.accumulation[index] ?? 0,
    lakeMask,
    lakeLevel,
    glacier: grid.glacier[index] ?? 0,
    delta,
    waterLevel,
    clearance,
  };
}

function flowVector(bake: HydrologyBake, index: number): Vec3 {
  const next = bake.grid.flow[index] ?? -1;
  if (next < 0) return { x: 0, y: 0, z: 0 };
  const from = readDirection(bake.direction, index);
  const to = readDirection(bake.direction, next);
  const tangent = sub(to, scale(from, dot(to, from)));
  const magnitude = Math.hypot(tangent.x, tangent.y, tangent.z);
  if (magnitude < 1e-8) return { x: 0, y: 0, z: 0 };
  return scale(tangent, 1 / magnitude);
}

function readDirection(direction: Float32Array, index: number): Vec3 {
  const offset = index * 3;
  return {
    x: direction[offset] ?? 0,
    y: direction[offset + 1] ?? 0,
    z: direction[offset + 2] ?? 0,
  };
}

/**
 * Meander plus a shorter octave, both seeded, so the channel wanders inside
 * one bake cell instead of following the cubemap grid.
 */
function meander(at: Vec3, seed: number, cellAngle: number): number {
  const freq = 1.35 / Math.max(cellAngle, 1e-4);
  const broad = simplex3(seed + 17, at.x * freq, at.y * freq, at.z * freq);
  const fine = simplex3(seed + 91, at.x * freq * 2.3, at.y * freq * 2.3, at.z * freq * 2.3);
  return (broad * 0.72 + fine * 0.28) * cellAngle * 0.42;
}

function distanceToSegment(
  point: Vec3,
  from: Vec3,
  to: Vec3,
): { signed: number; along: number; closest: Vec3; flow: Vec3 } {
  const span = sub(to, from);
  const spanTangent = sub(span, scale(from, dot(span, from)));
  const offset = sub(point, from);
  const offsetTangent = sub(offset, scale(from, dot(offset, from)));
  const length2 = dot(spanTangent, spanTangent);
  const along = length2 > 1e-16 ? clamp(dot(offsetTangent, spanTangent) / length2, 0, 1) : 0;
  const closest = normalize(add(from, scale(sub(to, from), along)));
  const abs = angularDistance(point, closest);
  const side = dot(cross(from, spanTangent), point);
  const flowLength = Math.hypot(spanTangent.x, spanTangent.y, spanTangent.z);
  return {
    signed: abs * (side >= 0 ? 1 : -1),
    along,
    closest,
    flow: flowLength > 1e-8 ? scale(spanTangent, 1 / flowLength) : { x: 0, y: 0, z: 0 },
  };
}

function smooth(edge0: number, edge1: number, value: number): number {
  const span = edge1 - edge0;
  if (span === 0) return value >= edge1 ? 1 : 0;
  const t = clamp((value - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}
