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
const COLLISION_RADIANS = 0.34;
const RIFT_RADIANS = 0.22;
const RIDGE_RADIANS = 0.2;
const TRENCH_END = 0.16;
// The volcano layer places arcs in this same lobe. Keep the two in step.
const ARC_START = 0.04;
const ARC_END = 0.28;

/** Separate streams so the province, the massifs, and the small ridges differ. */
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
 * Soft shoulder. 1 on the center line, 0 at `width`, and flat at the edge
 * so the belt fades out instead of ending in a scarp.
 */
function beltEnvelope(distance: number, width: number): number {
  if (!(width > 0) || distance >= width) return 0;
  const arch = Math.cos((distance / width) * Math.PI * 0.5);
  return arch * arch;
}

/** Zero at and outside the interval, so a trench and its arc meet the suture at 0. */
function lobe(distance: number, start: number, end: number): number {
  if (distance <= start || distance >= end) return 0;
  const t = (distance - start) / (end - start);
  const s = Math.sin(Math.PI * t);
  return s * s;
}

interface RangeShape {
  /** -1 in a valley province, +1 on a peak. Passes sit near 0. */
  signed: number;
  /** 0..1 shift of the cross-belt ridges, so they pinch instead of running straight. */
  across: number;
}

/**
 * Along-strike texture of a boundary belt.
 * A single smooth falloff is a cliff the length of the plate. This breaks
 * that wall into mountain provinces, passes, and valley provinces, and a
 * finer ridge so each province is a chain of peaks rather than one crest.
 */
function rangeShape(seed: number, x: number, y: number, z: number): RangeShape {
  const province = fbm((seed + RANGE_PROVINCE) >>> 0, x, y, z, {
    octaves: 2,
    frequency: 2.3,
    gain: 0.5,
  });
  const massif = ridgedMultifractal((seed + RANGE_MASSIF) >>> 0, x, y, z, {
    octaves: 3,
    frequency: 5.8,
    lacunarity: 2.05,
    gain: 0.55,
  });
  const ridge = ridgedMultifractal((seed + RANGE_RIDGE) >>> 0, x, y, z, {
    octaves: 2,
    frequency: 12,
    lacunarity: 2.2,
    gain: 0.5,
  });
  const local = massif * 0.62 + ridge * 0.38;
  const peaks = smooth01((province + 0.15) / 0.55) * (0.12 + 0.88 * local);
  const valley = smooth01((-province - 0.25) / 0.45);
  return {
    signed: peaks * (1 - valley) - valley * 0.55,
    across: ridge,
  };
}

/**
 * Two or three ridges across the belt, under the soft envelope.
 * `across` slides them so a crest dies out along the strike.
 */
function foldProfile(distance: number, width: number, across: number): number {
  const envelope = beltEnvelope(distance, width);
  if (envelope === 0) return 0;
  const u = distance / width;
  const wave = Math.sin((u * 2.15 + across * 0.9) * Math.PI);
  return envelope * (0.5 + 0.5 * Math.max(0, wave));
}

function sideLobe(distance: number, start: number, end: number, phase: number): number {
  const base = lobe(distance, start, end);
  if (base === 0) return 0;
  const u = (distance - start) / (end - start);
  const pinch = 0.4 + 0.6 * Math.max(0, Math.sin((u * 2 + phase) * Math.PI));
  return base * pinch;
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
    // Peaks, passes, and a few longitudinal valleys. Both plates sample the
    // same point on the suture, so the belt does not crack open.
    return mountains * foldProfile(distance, COLLISION_RADIANS, range.across) * range.signed;
  }
  if (kind === BoundaryKind.rift) {
    // A valley chain. High ridges become sills; low provinces are the deep floor.
    const floor =
      range.signed >= 0 ? 0.18 + 0.22 * (1 - range.signed) : 0.55 + 0.45 * -range.signed;
    return -rifts * (sameCrust ? 1 : 0.35) * beltEnvelope(distance, RIFT_RADIANS) * floor;
  }
  if (kind === BoundaryKind.ridge) {
    const crest = Math.max(0, range.signed);
    return (
      mountains * 0.45 * foldProfile(distance, RIDGE_RADIANS, range.across) * (0.2 + 0.8 * crest)
    );
  }
  if (kind === BoundaryKind.subduction) {
    if (ownerSubducts) {
      // Trench segments beside the suture, pinched where a range crosses.
      const floor = 0.3 + 0.7 * (range.signed < 0 ? -range.signed : 0.2 + 0.15 * range.across);
      return -rifts * sideLobe(distance, 0, TRENCH_END, range.across) * floor;
    }
    return (
      mountains *
      0.7 *
      sideLobe(distance, ARC_START, ARC_END, range.across) *
      Math.max(0, range.signed)
    );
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
