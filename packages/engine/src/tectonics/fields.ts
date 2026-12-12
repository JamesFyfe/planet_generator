import type { BakeFieldSource } from "../bake/cubemap";
import { craterReliefMeters } from "../features/craters";
import { fbm, ridgedMultifractal } from "../noise/fractal";
import { simplex3 } from "../noise/simplex";
import type { PlanetParams } from "../params";
import { reliefScale } from "../relief";
import { clamp } from "../vec3";
import {
  BoundaryKind,
  CrustKind,
  findNeighborhood,
  hotspotInfluence,
  warpDirection,
  writeBoundary,
} from "./plates";
import type { Hotspot, Plate, PlateModel } from "./plates";

/**
 * Reference meters on a 50 km planet. Shelves stay when
 * activity is zero so continents are not only a noise mask. The height is
 * scaled with radius when a surface is built. A 2 km shelf on a 50 km world
 * froze the plateaus and dumped their moisture on the first climb.
 */
export const CONTINENT_SHELF_M = 700;
export const OCEAN_BASIN_M = 1_450;

const COAST_RADIANS = 0.2;
/**
 * Half-width of a collision crest, in radians. About 5 km on the 50 km
 * reference planet. The old 0.34 rad belt was a 17 km soft dome.
 */
const COLLISION_RADIANS = 0.1;
/** Wider than the crest, with a flat floor, so a rift stays a valley. */
const RIFT_RADIANS = 0.17;
const RIDGE_RADIANS = 0.12;
const TRENCH_END = 0.045;
// Volcano stamps still use the wider 0.04–0.28 lobe. This crest is the uplift.
const ARC_START = 0.04;
const ARC_END = 0.14;

/** Separate streams so the long chains, the peaks, and the crest grain differ. */
const RANGE_PROVINCE = 0x6c62272e;
const RANGE_MASSIF = 0x85ebca6b;
const RANGE_RIDGE = 0xc2b2ae35;

/**
 * Channels written by {@link tectonicFieldSource}. Append a spec and a write
 * in that source to put another scalar on the same cubemap.
 */
export const TECTONIC_CHANNELS = [
  { id: "height", filter: "bilinear" },
  { id: "uplift", filter: "bilinear" },
  { id: "boundaryDistance", filter: "bilinear" },
  { id: "hotspot", filter: "bilinear" },
  { id: "plateId", filter: "nearest" },
  { id: "boundary", filter: "nearest" },
  { id: "crust", filter: "nearest" },
] as const;

export function tectonicActivity(params: PlanetParams): number {
  if (!Number.isFinite(params.tectonicActivity)) return 0;
  return Math.max(0, params.tectonicActivity);
}

export function tectonicReliefMeters(params: PlanetParams): number {
  const activity = tectonicActivity(params);
  const mountains = Math.max(0, params.mountainHeight) * activity;
  const rifts = Math.max(0, params.riftDepth) * activity;
  return CONTINENT_SHELF_M + OCEAN_BASIN_M + mountains + rifts;
}

/**
 * Largest |radial displacement| the height function can produce, in meters.
 * Crater stamps sit on the shelf, so a dense field needs room for one bowl
 * and its rim. Density zero adds nothing.
 */
/**
 * Tallest volcano cone the stamps can add. Density 0 adds nothing, so the
 * default planet's relief bound stays where it was. Keep this in step with
 * `volcanoMaxHeight`: the cone height is never above that slider.
 */
function volcanoReliefMeters(params: PlanetParams): number {
  if (!(params.volcanoDensity > 0)) return 0;
  const height = params.volcanoMaxHeight;
  return Number.isFinite(height) ? Math.max(0, height) : 0;
}

/** Deepest canyon cut. Count 0 adds nothing, matching the untouched height field. */
function canyonReliefMeters(params: PlanetParams): number {
  if (!(params.canyonCount > 0)) return 0;
  const depth = params.canyonDepth;
  return Number.isFinite(depth) ? Math.max(0, depth) : 0;
}

/**
 * Tallest dune crest. Amount 0 adds nothing. Keep the 48 m in step with
 * `DUNE_CREST_M` in the dune layer.
 */
function duneReliefMeters(params: PlanetParams): number {
  if (!(params.duneAmount > 0)) return 0;
  const amount = params.duneAmount;
  return Number.isFinite(amount) ? Math.max(0, amount) * 48 : 0;
}

export function terrainRelief(params: PlanetParams): number {
  const scale = reliefScale(params.radius);
  return (
    (tectonicReliefMeters(params) + Math.abs(params.amplitude)) * scale +
    craterReliefMeters(params) +
    volcanoReliefMeters(params) +
    canyonReliefMeters(params) +
    duneReliefMeters(params)
  );
}

function smooth01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * Sharp crest and a steep wall. 1 on the center line, 0 at `width`.
 * The power pulls height into the inner part of the belt, and the toe
 * eases so the shelf does not end in a step.
 */
function rigidCrest(distance: number, width: number): number {
  if (!(width > 0) || distance >= width) return 0;
  const u = distance / width;
  const shaped = Math.pow(1 - u, 2.6);
  if (u <= 0.78) return shaped;
  const t = (u - 0.78) / 0.22;
  const fade = 1 - t * t * (3 - 2 * t);
  return shaped * fade;
}

/** One crest, offset from the suture, same steep wall as a collision range. */
function arcCrest(distance: number, start: number, end: number): number {
  if (!(end > start) || distance <= start || distance >= end) return 0;
  const mid = (start + end) * 0.5;
  const half = (end - start) * 0.5;
  return rigidCrest(Math.abs(distance - mid), half);
}

/**
 * U-shaped valley. The floor stays wide so a narrower rift is not a slot.
 */
function valleyEnvelope(distance: number, width: number): number {
  if (!(width > 0) || distance >= width) return 0;
  const u = distance / width;
  const floorEnd = 0.46;
  if (u <= floorEnd) return 1;
  const t = (u - floorEnd) / (1 - floorEnd);
  const wall = Math.cos(t * Math.PI * 0.5);
  return wall * wall;
}

/** Rounded swell for an ocean ridge. A collision crest here would be a knife. */
function softSwell(distance: number, width: number): number {
  if (!(width > 0) || distance >= width) return 0;
  const arch = Math.cos((distance / width) * Math.PI * 0.5);
  return arch * arch;
}

interface RangeShape {
  /** 0 in a gap, about 0.2 on a pass, 1 on a summit. Never negative. */
  crest: number;
}

/**
 * Along-strike texture of a boundary belt.
 * Province frequency is low so a range runs along the boundary. Peak
 * frequency is higher so that run breaks into summits and lower saddles
 * instead of one wall or a field of spikes.
 */
function rangeShape(seed: number, x: number, y: number, z: number): RangeShape {
  const chain = fbm((seed + RANGE_PROVINCE) >>> 0, x, y, z, {
    octaves: 2,
    frequency: 0.72,
    gain: 0.42,
  });
  const massif = ridgedMultifractal((seed + RANGE_MASSIF) >>> 0, x, y, z, {
    octaves: 3,
    frequency: 2.7,
    lacunarity: 2.05,
    gain: 0.5,
  });
  const grain = ridgedMultifractal((seed + RANGE_RIDGE) >>> 0, x, y, z, {
    octaves: 2,
    frequency: 5.6,
    lacunarity: 2.15,
    gain: 0.4,
  });
  const range = smooth01((chain + 0.22) / 0.95);
  const peaked = Math.pow(smooth01((massif - 0.28) / 0.52), 1.2);
  const crest = range * (0.2 + 0.8 * peaked) * (0.93 + 0.07 * grain);
  return { crest };
}

function boundaryRelief(
  params: PlanetParams,
  kind: number,
  strength: number,
  distance: number,
  sameCrust: boolean,
  ownerSubducts: boolean,
  x: number,
  y: number,
  z: number,
  seed: number,
): number {
  const activity = tectonicActivity(params);
  if (activity === 0 || strength === 0) return 0;
  const mountains = Math.max(0, params.mountainHeight) * activity * strength;
  const rifts = Math.max(0, params.riftDepth) * activity * strength;
  const range = rangeShape(seed, x, y, z);
  if (kind === BoundaryKind.collision) {
    // The crest stays on the suture. Both plates sample that same line,
    // so the belt does not crack open into two parallel ridges.
    return mountains * rigidCrest(distance, COLLISION_RADIANS) * range.crest;
  }
  if (kind === BoundaryKind.rift) {
    // Sills where a chain would peak. The cross-section stays a wide floor.
    const sill = 0.42 + 0.58 * (1 - range.crest);
    return -rifts * (sameCrust ? 1 : 0.35) * valleyEnvelope(distance, RIFT_RADIANS) * sill;
  }
  if (kind === BoundaryKind.ridge) {
    return mountains * 0.34 * softSwell(distance, RIDGE_RADIANS) * (0.28 + 0.72 * range.crest);
  }
  if (kind === BoundaryKind.subduction) {
    if (ownerSubducts) {
      const deep = 0.48 + 0.52 * (1 - range.crest);
      return -rifts * valleyEnvelope(distance, TRENCH_END) * deep;
    }
    return mountains * 0.82 * arcCrest(distance, ARC_START, ARC_END) * range.crest;
  }
  return 0;
}

export function tectonicFieldSource(params: PlanetParams, model: PlateModel): BakeFieldSource {
  const warped = { x: 0, y: 0, z: 0 };
  const neighborhood = { index: 0, other: 0, distance: 0 };
  const boundary = { kind: BoundaryKind.none, strength: 0, aSubducts: false };
  const plates = model.plates;
  const hotspots: readonly Hotspot[] = model.hotspots;

  return {
    specs: TECTONIC_CHANNELS,
    write(dir, out, offset) {
      warpDirection(model.warpSeed, dir, model.warpAmount, warped);
      findNeighborhood(plates, warped.x, warped.y, warped.z, neighborhood);
      const owner: Plate | undefined = plates[neighborhood.index];
      const other: Plate | undefined = plates[neighborhood.other];
      if (!owner || !other) {
        out[offset] = 0;
        out[offset + 1] = 0;
        out[offset + 2] = Math.PI;
        out[offset + 3] = 0;
        out[offset + 4] = 0;
        out[offset + 5] = BoundaryKind.none;
        out[offset + 6] = CrustKind.oceanic;
        return;
      }

      const distance = neighborhood.distance;
      if (owner.id === other.id) {
        boundary.kind = BoundaryKind.none;
        boundary.strength = 0;
        boundary.aSubducts = false;
      } else {
        writeBoundary(owner, other, warped.x, warped.y, warped.z, boundary);
      }

      const shelf = owner.crust === CrustKind.continental ? CONTINENT_SHELF_M : -OCEAN_BASIN_M;
      const sameCrust = owner.crust === other.crust;
      // The ramp is 0 on the suture. Jaggedness grows away from it so the
      // two plates still meet, and the margin is not a straight scarp.
      const coast = smooth01(distance / COAST_RADIANS);
      const coastNoise = simplex3(
        (model.warpSeed + 0x27d4eb2d) >>> 0,
        warped.x * 6,
        warped.y * 6,
        warped.z * 6,
      );
      const base = sameCrust ? shelf : shelf * coast * Math.max(0, 1 + coastNoise * 0.5 * coast);
      const uplift = boundaryRelief(
        params,
        boundary.kind,
        boundary.strength,
        distance,
        sameCrust,
        boundary.aSubducts,
        warped.x,
        warped.y,
        warped.z,
        model.warpSeed,
      );

      out[offset] = base + uplift;
      out[offset + 1] = uplift;
      out[offset + 2] = distance;
      out[offset + 3] = hotspotInfluence(hotspots, dir.x, dir.y, dir.z);
      out[offset + 4] = owner.id;
      out[offset + 5] = boundary.kind;
      out[offset + 6] = owner.crust;
    },
  };
}
