import { biomeIndex } from "../data/biomes";
import { MATERIAL_SALT } from "../data/materials";
import { climateBake, sampleClimate } from "../climate/bake";
import type { ClimatePoint } from "../climate/bake";
import {
  CLIMATE_BAKE_RESOLUTION,
  climateCellCount,
  climateCellDirection,
  climateNeighbors,
} from "../climate/grid";
import type { Vec3 } from "../noise/domainWarp";
import type { PlanetParams } from "../params";
import { normalizeSeed } from "../prng";
import { effectiveSeaLevel } from "../relief";
import { angularDistance, clamp, smoothstep } from "../vec3";
import type { FeatureIndex, FeatureLayer, FeatureOverride, FeatureStamp } from "./layer";
import { createSphereHash } from "./sphereHash";

/** After dunes, so a playa stays flat instead of inheriting a ridge. */
export const SALT_LAYER_ORDER = 600;
/** Salt coverage occupies the upper half of the shared feature mask. */
export const SALT_MASK_FLOOR = 0.52;
const SALT_CAP = 80;
const CELL_ANGLE = Math.PI / (2 * CLIMATE_BAKE_RESOLUTION);

const DESERT = biomeIndex("desert");
const SAVANNA = biomeIndex("savanna");
const OCEAN = biomeIndex("ocean");
const ICE = biomeIndex("ice_cap");

export interface SaltFlat extends FeatureStamp {
  /** Absolute radial height of the dry floor, meters. */
  readonly floor: number;
  /** Climate-grid cell this basin was taken from. */
  readonly cell: number;
}

const EMPTY_INDEX: FeatureIndex = {
  stamps: [],
  query: () => [],
};

function hashUnit(seed: number, n: number): number {
  let x = (normalizeSeed(seed) ^ Math.imul(n + 1, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  x = (x ^ (x >>> 16)) >>> 0;
  return x / 4294967296;
}

/** Desert, or a dry savanna. Wet biomes are not playas. */
export function saltClimateAllows(climate: ClimatePoint): boolean {
  if (climate.biomeId === OCEAN || climate.biomeId === ICE) return false;
  if (climate.biomeId === DESERT || climate.secondaryBiomeId === DESERT) {
    return climate.moisture < 0.42;
  }
  return climate.biomeId === SAVANNA && climate.moisture < 0.3;
}

interface BasinCandidate {
  cell: number;
  direction: Vec3;
  /** Meters. How far the cell sits under its lowest neighbor. */
  drop: number;
  seaRelative: number;
}

function findBasins(params: PlanetParams): BasinCandidate[] {
  const bake = climateBake(params);
  const neighbors = climateNeighbors(bake.resolution);
  const count = climateCellCount(bake.resolution);
  const found: BasinCandidate[] = [];
  for (let cell = 0; cell < count; cell++) {
    const seaRelative = bake.seaRelativeHeight[cell] ?? 0;
    if (seaRelative < 6 || seaRelative > 700) continue;
    const slope = bake.slope[cell] ?? 1;
    if (slope > 0.16) continue;
    const direction = climateCellDirection(cell, bake.resolution);
    const climate = sampleClimate(params, direction, seaRelative);
    if (!saltClimateAllows(climate)) continue;
    let drop = Infinity;
    let basin = true;
    for (let side = 0; side < 4; side++) {
      const neighbor = neighbors[cell * 4 + side] ?? cell;
      const other = bake.seaRelativeHeight[neighbor] ?? seaRelative;
      if (!(other > seaRelative + 4)) {
        basin = false;
        break;
      }
      drop = Math.min(drop, other - seaRelative);
    }
    if (!basin || !(drop < Infinity)) continue;
    found.push({ cell, direction, drop, seaRelative });
  }
  found.sort((a, b) => b.drop - a.drop || a.cell - b.cell);
  return found;
}

function tooClose(stamps: readonly SaltFlat[], direction: Vec3, minAngle: number): boolean {
  for (const stamp of stamps) {
    if (angularDistance(stamp.direction, direction) < minAngle) return true;
  }
  return false;
}

function generateSalt(params: PlanetParams): FeatureIndex {
  if (!(params.saltFlatFrequency > 0) || !(params.radius > 0)) return EMPTY_INDEX;
  const basins = findBasins(params);
  const keep = Math.min(
    SALT_CAP,
    Math.round(clamp(params.saltFlatFrequency, 0, 1) * basins.length),
  );
  if (keep <= 0) return EMPTY_INDEX;
  const seed = normalizeSeed(params.seed);
  const stamps: SaltFlat[] = [];
  for (let index = 0; index < basins.length && stamps.length < keep; index++) {
    const basin = basins[index];
    if (!basin) continue;
    const reach = CELL_ANGLE * (2.1 + 1.3 * hashUnit(seed, basin.cell));
    if (tooClose(stamps, basin.direction, reach * 1.05)) continue;
    const floor = effectiveSeaLevel(params) + Math.max(4, basin.seaRelative);
    stamps.push({
      id: stamps.length,
      direction: basin.direction,
      influence: reach,
      age: 0,
      floor,
      cell: basin.cell,
    });
  }
  if (stamps.length === 0) return EMPTY_INDEX;
  return createSphereHash(stamps);
}

/** 1 across the floor, 0 at the rim, flat derivative at both so the pan does not crease. */
export function saltProfile(u: number): number {
  if (!(u >= 0) || u >= 1) return 0;
  const shoulder = 0.58;
  if (u <= shoulder) return 1;
  return smoothstep(1, shoulder, u);
}

export function saltHit(
  direction: Vec3,
  nearby: readonly FeatureStamp[],
): { weight: number; floor: number } {
  let weight = 0;
  let floor = 0;
  for (const stamp of nearby) {
    const flat = stamp as SaltFlat;
    if (!(flat.influence > 0)) continue;
    const u = angularDistance(direction, flat.direction) / flat.influence;
    const profile = saltProfile(u);
    if (profile > weight) {
      weight = profile;
      floor = flat.floor;
    }
  }
  return { weight, floor };
}

export const saltLayer: FeatureLayer = {
  id: "salt",
  order: SALT_LAYER_ORDER,
  generate: generateSalt,
  applyHeight(direction, height, context, nearby) {
    if (!(context.params.saltFlatFrequency > 0) || nearby.length === 0) return height;
    if (height < effectiveSeaLevel(context.params)) return height;
    const hit = saltHit(direction, nearby);
    if (!(hit.weight > 0)) return height;
    return height + (hit.floor - height) * hit.weight;
  },
  applySurface(direction, context, nearby): FeatureOverride | undefined {
    if (!(context.params.saltFlatFrequency > 0) || nearby.length === 0) return undefined;
    const hit = saltHit(direction, nearby);
    if (hit.weight < 0.62) return undefined;
    return { materialId: MATERIAL_SALT };
  },
  mask(direction, nearby, context) {
    if (!(context.params.saltFlatFrequency > 0) || nearby.length === 0) return 0;
    const hit = saltHit(direction, nearby);
    if (!(hit.weight > 0)) return 0;
    return SALT_MASK_FLOOR + hit.weight * (1 - SALT_MASK_FLOOR);
  },
};
