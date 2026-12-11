import { biomeIndex } from "../data/biomes";
import { MATERIAL_STRATIFIED } from "../data/materials";
import { sampleClimate } from "../climate/bake";
import type { Vec3 } from "../noise/domainWarp";
import { domainWarp } from "../noise/domainWarp";
import { ridgedMultifractal } from "../noise/fractal";
import type { PlanetParams } from "../params";
import { normalizeSeed } from "../prng";
import { effectiveSeaLevel, reliefScale } from "../relief";
import { terrainHeight } from "../terrain";
import { getGlobalBake } from "../tectonics/bake";
import { BoundaryKind, findNeighborhood, warpDirection, writeBoundary } from "../tectonics/plates";
import type { Plate, PlateModel } from "../tectonics/plates";
import { createPlateModel } from "../tectonics/plates";
import {
  add,
  angularDistance,
  clamp,
  cross,
  dot,
  normalize,
  scale,
  smoothstep,
  sub,
} from "../vec3";
import type {
  FeatureHeightContext,
  FeatureIndex,
  FeatureLayer,
  FeatureOverride,
  FeatureStamp,
} from "./layer";
import { createSphereHash } from "./sphereHash";

/** Feature-layer order. Craters are 100 and volcanoes are 200. */
export const CANYON_LAYER_ORDER = 300;
/** Slider cap. A longer list stops adding segments. */
export const MAX_CANYON_COUNT = 40;
const MAX_CANYON_SEGMENTS = 2048;
const CANYON_SALT = 0x6e796163;
const FIELD_SALT = 0x63616e79;
/**
 * Coarse grids widen a scar until it covers a couple of cells, then give up.
 * The stored influence uses the widest of those so a chunk still finds the segment.
 */
const FADE_START_CELLS = 0.45;
const FADE_FULL_CELLS = 3.5;
const BROADEN_TARGET_CELLS = 2.4;
const MAX_BROADEN = 5;
/** Beds in the wall. The shader uses the same 64 m period. */
export const CANYON_STRATUM_METERS = 64;
const Y_AXIS: Vec3 = { x: 0, y: 1, z: 0 };
const X_AXIS: Vec3 = { x: 1, y: 0, z: 0 };
const WALK_STEP = 0.045;

export const CanyonKind = {
  erosional: 0,
  rift: 1,
  trench: 2,
} as const;

/**
 * One polyline segment. Chunks query the sphere hash, so a vertex only sees
 * segments whose widened footprint reaches it.
 */
export interface CanyonSegment extends FeatureStamp {
  readonly canyonId: number;
  readonly kind: number;
  readonly a: Vec3;
  readonly b: Vec3;
  /** Along-track parameter at `a` and `b`, 0 at the start and 1 at the end. */
  readonly s0: number;
  readonly s1: number;
  /** Centerline depth when the along-track profile is 1, meters. */
  readonly depth: number;
  /** Full width when the along-track profile is 1, meters. */
  readonly width: number;
  readonly steep: number;
  readonly floorSlope: number;
  readonly steps: number;
  /** Fraction of the half-width that stays a floor. */
  readonly floor: number;
  readonly phase: number;
}

export interface CanyonSegmentInput {
  id: number;
  canyonId: number;
  kind: number;
  a: Vec3;
  b: Vec3;
  s0: number;
  s1: number;
  depth: number;
  width: number;
  steep: number;
  floorSlope: number;
  steps: number;
  floor: number;
  phase: number;
  planetRadius: number;
}

export interface CanyonShape {
  steep: number;
  floorSlope: number;
  steps: number;
  floor: number;
}

/**
 * Sea level is the floor. A cut may remove later stamps and the detail on
 * the shelf, and it stops at this elevation so the ocean is left alone.
 */
export function canyonMinFloor(params: PlanetParams): number {
  return effectiveSeaLevel(params);
}

/** 0 at both ends, 1 in the middle, flat derivative at the ends and the middle. */
export function canyonAlongProfile(s: number): number {
  if (!(s > 0) || s >= 1) return 0;
  return s <= 0.5 ? smoothstep(0, 0.5, s) : smoothstep(1, 0.5, s);
}

/** Width follows the same taper so a canyon does not start at full width. */
export function canyonWidthScale(s: number): number {
  return 0.22 + 0.78 * canyonAlongProfile(s);
}

/**
 * 0 when the scar is narrower than the grid can hold, 1 when it is resolved.
 * In between the scar stays partly deep and is widened so it is not one vertex.
 */
export function canyonLod(
  widthMeters: number,
  gridStepMeters: number | undefined,
): {
  fade: number;
  broaden: number;
} {
  if (gridStepMeters === undefined || !(gridStepMeters > 0) || !(widthMeters > 0)) {
    return { fade: 1, broaden: 1 };
  }
  const cells = widthMeters / gridStepMeters;
  if (cells >= FADE_FULL_CELLS) return { fade: 1, broaden: 1 };
  if (cells <= FADE_START_CELLS) return { fade: 0, broaden: 1 };
  const broaden = clamp(BROADEN_TARGET_CELLS / cells, 1, MAX_BROADEN);
  const t = (cells - FADE_START_CELLS) / (FADE_FULL_CELLS - FADE_START_CELLS);
  const smooth = t * t * (3 - 2 * t);
  return { fade: 0.42 + 0.58 * smooth, broaden };
}

function terrace01(t: number, steps: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const count = Math.max(1, steps);
  const x = t * count;
  const index = Math.min(count - 1, Math.floor(x));
  const fraction = x - index;
  // The tread is flat. The riser is the last part of the step and meets the
  // next tread with a zero derivative, so the wall does not crease.
  const riser = smoothstep(0.72, 1, fraction);
  return (index + riser) / count;
}

/**
 * Depth factor across the canyon. `u` is 0 on the centerline and 1 at the rim.
 * `side` is -1..1 across the floor. The centerline is the deepest point, so a
 * sloped floor only rises toward one wall.
 */
export function canyonCrossProfile(u: number, side: number, shape: CanyonShape): number {
  if (!(u >= 0) || u >= 1) return 0;
  const floor = clamp(shape.floor, 0.08, 0.7);
  const steep = clamp(shape.steep, 0, 1);
  const slope = clamp(shape.floorSlope, 0, 1);
  const side01 = clamp(side, -1, 1) * 0.5 + 0.5;
  const edgeDrop = slope * 0.18 * side01;
  if (u <= floor) return 1 - edgeDrop * smoothstep(0, 1, u / floor);
  const t = (u - floor) / (1 - floor);
  const climbed = terrace01(t, Math.max(1, Math.round(shape.steps)));
  const shoulder = 0.05 + 0.7 * steep;
  const held = 1 - smoothstep(shoulder, 1, climbed);
  return (1 - edgeDrop) * held;
}

export function canyonSegment(input: CanyonSegmentInput): CanyonSegment {
  const radius = input.planetRadius;
  const width = Math.max(0, input.width);
  const span = angularDistance(input.a, input.b);
  const halfWidth = radius > 0 ? (width * 0.5 * MAX_BROADEN) / radius : 0;
  return {
    id: input.id,
    canyonId: input.canyonId,
    direction: normalize(add(input.a, input.b)),
    influence: Math.min(Math.PI * 0.9, span * 0.5 + halfWidth + 1e-4),
    age: 0,
    kind: input.kind,
    a: input.a,
    b: input.b,
    s0: clamp(input.s0, 0, 1),
    s1: clamp(input.s1, 0, 1),
    depth: Math.max(0, input.depth),
    width,
    steep: clamp(input.steep, 0, 1),
    floorSlope: clamp(input.floorSlope, 0, 1),
    steps: Math.max(1, Math.round(input.steps)),
    floor: clamp(input.floor, 0.08, 0.7),
    phase: input.phase,
  };
}

function hashUnit(seed: number, n: number): number {
  let x = (normalizeSeed(seed) ^ Math.imul(n + 1, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  x = (x ^ (x >>> 16)) >>> 0;
  return x / 4294967296;
}

function copyPoint(point: Vec3): Vec3 {
  return { x: point.x, y: point.y, z: point.z };
}

function unitOr(vector: Vec3, fallback: Vec3): Vec3 {
  const len = Math.hypot(vector.x, vector.y, vector.z);
  if (!(len > 1e-8)) return fallback;
  return scale(vector, 1 / len);
}

function geodesic(origin: Vec3, tangent: Vec3, angle: number): Vec3 {
  const radial = dot(tangent, origin);
  const flat = sub(tangent, scale(origin, radial));
  const len = Math.hypot(flat.x, flat.y, flat.z);
  if (!(len > 1e-8) || angle === 0) return copyPoint(origin);
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle) / len;
  return normalize(add(scale(origin, cosine), scale(flat, sine)));
}

function tangentToward(from: Vec3, to: Vec3): Vec3 {
  return sub(to, scale(from, dot(to, from)));
}

function rotateTangent(origin: Vec3, tangent: Vec3, delta: number): Vec3 {
  const radial = dot(tangent, origin);
  const flat = sub(tangent, scale(origin, radial));
  const len = Math.hypot(flat.x, flat.y, flat.z);
  if (!(len > 1e-8)) return flat;
  const unit = scale(flat, 1 / len);
  const bitangent = cross(origin, unit);
  return add(scale(unit, Math.cos(delta)), scale(bitangent, Math.sin(delta)));
}

function frameAt(origin: Vec3): { east: Vec3; north: Vec3 } {
  const axis = Math.abs(origin.y) < 0.85 ? Y_AXIS : X_AXIS;
  const east = normalize(cross(axis, origin));
  return { east, north: cross(origin, east) };
}

function segmentDistance(point: Vec3, a: Vec3, b: Vec3): { distance: number; fraction: number } {
  const nx = a.y * b.z - a.z * b.y;
  const ny = a.z * b.x - a.x * b.z;
  const nz = a.x * b.y - a.y * b.x;
  const nLen = Math.hypot(nx, ny, nz);
  const span = angularDistance(a, b);
  if (!(nLen > 1e-8) || !(span > 1e-6)) {
    return { distance: angularDistance(point, a), fraction: 0 };
  }
  const inv = 1 / nLen;
  const plane = point.x * nx * inv + point.y * ny * inv + point.z * nz * inv;
  const px = point.x - nx * inv * plane;
  const py = point.y - ny * inv * plane;
  const pz = point.z - nz * inv * plane;
  const tLen = Math.hypot(px, py, pz);
  if (!(tLen > 1e-8)) return { distance: Math.PI / 2, fraction: 0 };
  const closest = { x: px / tLen, y: py / tLen, z: pz / tLen };
  const ab = dot(a, b);
  const ac = dot(a, closest);
  const bc = dot(b, closest);
  if (ac >= ab - 1e-7 && bc >= ab - 1e-7) {
    const along = angularDistance(a, closest);
    return { distance: angularDistance(point, closest), fraction: clamp(along / span, 0, 1) };
  }
  const da = angularDistance(point, a);
  const db = angularDistance(point, b);
  return da <= db ? { distance: da, fraction: 0 } : { distance: db, fraction: 1 };
}

function sideAmount(point: Vec3, a: Vec3, b: Vec3, halfAngle: number): number {
  const nx = a.y * b.z - a.z * b.y;
  const ny = a.z * b.x - a.x * b.z;
  const nz = a.x * b.y - a.y * b.x;
  const nLen = Math.hypot(nx, ny, nz);
  if (!(nLen > 1e-8) || !(halfAngle > 0)) return 0;
  const signed = (point.x * nx + point.y * ny + point.z * nz) / nLen;
  return clamp(signed / halfAngle, -1, 1);
}

interface SegmentHit {
  cut: number;
  coverage: number;
}

function shapeOf(segment: CanyonSegment): CanyonShape {
  return {
    steep: segment.steep,
    floorSlope: segment.floorSlope,
    steps: segment.steps,
    floor: segment.floor,
  };
}

function hitSegment(
  segment: CanyonSegment,
  direction: Vec3,
  radius: number,
  gridStepMeters: number | undefined,
): SegmentHit | undefined {
  if (!(radius > 0) || !(segment.depth > 0) || !(segment.width > 0)) return undefined;
  const lod = canyonLod(segment.width, gridStepMeters);
  if (lod.fade <= 0) return undefined;
  const closest = segmentDistance(direction, segment.a, segment.b);
  const s = segment.s0 + (segment.s1 - segment.s0) * closest.fraction;
  const along = canyonAlongProfile(s);
  if (!(along > 0)) return undefined;
  const halfMeters = segment.width * canyonWidthScale(s) * lod.broaden * 0.5;
  const halfAngle = halfMeters / radius;
  if (!(halfAngle > 0) || closest.distance >= halfAngle) return undefined;
  const u = closest.distance / halfAngle;
  const side = sideAmount(direction, segment.a, segment.b, halfAngle);
  const shape = canyonCrossProfile(u, side, shapeOf(segment));
  if (!(shape > 0)) return undefined;
  const wobble = 0.88 + 0.12 * Math.sin(s * Math.PI * 3 + segment.phase);
  const cut = segment.depth * along * shape * wobble * lod.fade;
  const coverage = (1 - smoothstep(0.5, 1, u)) * along * lod.fade;
  return { cut, coverage };
}

export function applyCanyonList(
  direction: Vec3,
  height: number,
  segments: readonly CanyonSegment[],
  context: FeatureHeightContext,
): number {
  if (segments.length === 0) return height;
  const floor = canyonMinFloor(context.params);
  if (!(height > floor)) return height;
  const radius = context.params.radius;
  const limit = Math.max(0, context.params.canyonDepth) * reliefScale(context.params.radius);
  let cut = 0;
  for (const segment of segments) {
    const hit = hitSegment(segment, direction, radius, context.gridStepMeters);
    if (hit && hit.cut > cut) cut = hit.cut;
  }
  if (!(cut > 0)) return height;
  return Math.max(floor, height - Math.min(cut, limit));
}

function asCanyon(stamp: FeatureStamp): CanyonSegment {
  return stamp as CanyonSegment;
}

function nearbySegments(nearby: readonly FeatureStamp[]): readonly CanyonSegment[] {
  return nearby as readonly CanyonSegment[];
}

const EMPTY_INDEX: FeatureIndex = {
  stamps: [],
  query: () => [],
};

function profileFor(kind: number, steepness: number, floorSlope: number): CanyonShape {
  const steep = clamp(steepness, 0, 1);
  const slope = clamp(floorSlope, 0, 1);
  if (kind === CanyonKind.rift) {
    return {
      steep: clamp(0.28 + steep * 0.35, 0, 1),
      floorSlope: slope * 0.2,
      steps: 2,
      floor: 0.52,
    };
  }
  if (kind === CanyonKind.trench) {
    return {
      steep: clamp(0.62 + steep * 0.38, 0, 1),
      floorSlope: slope * 0.4,
      steps: 3,
      floor: 0.22,
    };
  }
  return { steep, floorSlope: slope, steps: 5, floor: 0.16 };
}

function scaledSize(kind: number, depth: number, width: number): { depth: number; width: number } {
  if (kind === CanyonKind.rift) return { depth: depth * 0.68, width: width * 2.15 };
  if (kind === CanyonKind.trench) return { depth: depth * 0.95, width: width * 1.2 };
  return { depth, width };
}

function segmentsFromPath(
  points: readonly Vec3[],
  kind: number,
  depth: number,
  width: number,
  steepness: number,
  floorSlope: number,
  phase: number,
  canyonId: number,
  radius: number,
  idStart: number,
): CanyonSegment[] {
  if (points.length < 2) return [];
  const lengths: number[] = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1];
    const to = points[i];
    const span = from && to ? angularDistance(from, to) : 0;
    lengths.push(span);
    total += span;
  }
  if (!(total > 1e-6)) return [];
  const shape = profileFor(kind, steepness, floorSlope);
  const size = scaledSize(kind, depth, width);
  const out: CanyonSegment[] = [];
  let traveled = 0;
  let id = idStart;
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1];
    const to = points[i];
    const span = lengths[i - 1] ?? 0;
    if (!from || !to || !(span > 1e-6)) {
      traveled += span;
      continue;
    }
    out.push(
      canyonSegment({
        id,
        canyonId,
        kind,
        a: from,
        b: to,
        s0: traveled / total,
        s1: (traveled + span) / total,
        depth: Math.min(depth, size.depth),
        width: size.width,
        steep: shape.steep,
        floorSlope: shape.floorSlope,
        steps: shape.steps,
        floor: shape.floor,
        phase,
        planetRadius: radius,
      }),
    );
    traveled += span;
    id += 1;
  }
  return out;
}

interface Site {
  kind: number;
  strength: number;
  distance: number;
  owner: Plate;
  other: Plate;
  point: Vec3;
}

function bisector(a: Vec3, b: Vec3): { mid: Vec3; strike: Vec3 } | undefined {
  const mid = add(a, b);
  const midLen = Math.hypot(mid.x, mid.y, mid.z);
  if (!(midLen > 1e-8)) return undefined;
  const m = scale(mid, 1 / midLen);
  const strike = cross(m, sub(a, b));
  const strikeLen = Math.hypot(strike.x, strike.y, strike.z);
  if (!(strikeLen > 1e-8)) return undefined;
  return { mid: m, strike: scale(strike, 1 / strikeLen) };
}

function geographicFromWarped(model: PlateModel, target: Vec3): Vec3 {
  if (!(model.warpAmount > 0)) return copyPoint(target);
  let point = copyPoint(target);
  const warped = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < 8; i++) {
    warpDirection(model.warpSeed, point, model.warpAmount, warped);
    const gain = 0.75;
    const x = point.x + gain * (target.x - warped.x);
    const y = point.y + gain * (target.y - warped.y);
    const z = point.z + gain * (target.z - warped.z);
    const len = Math.hypot(x, y, z);
    if (!(len > 1e-8)) break;
    point = { x: x / len, y: y / len, z: z / len };
  }
  return point;
}

function classify(model: PlateModel, point: Vec3): Site | undefined {
  const warped = { x: 0, y: 0, z: 0 };
  warpDirection(model.warpSeed, point, model.warpAmount, warped);
  const neighborhood = findNeighborhood(model.plates, warped.x, warped.y, warped.z, {
    index: 0,
    other: 0,
    distance: 0,
  });
  const owner = model.plates[neighborhood.index];
  const other = model.plates[neighborhood.other];
  if (!owner || !other || owner.id === other.id) return undefined;
  const boundary = writeBoundary(owner, other, warped.x, warped.y, warped.z, {
    kind: BoundaryKind.none,
    strength: 0,
    aSubducts: false,
  });
  return {
    kind: boundary.kind,
    strength: boundary.strength,
    distance: neighborhood.distance,
    owner,
    other,
    point: copyPoint(point),
  };
}

function samePair(site: Site, a: number, b: number): boolean {
  return (
    (site.owner.id === a && site.other.id === b) || (site.owner.id === b && site.other.id === a)
  );
}

function settle(model: PlateModel, guess: Vec3, pairA: number, pairB: number): Site | undefined {
  let current = guess;
  let best: Site | undefined;
  for (let i = 0; i < 6; i++) {
    const site = classify(model, current);
    if (!site || !samePair(site, pairA, pairB)) {
      if (best && best.distance < 0.06) return best;
      return undefined;
    }
    if (!best || site.distance < best.distance) best = site;
    if (site.distance < 0.02) return site;
    const step = Math.min(0.05, Math.max(0.008, site.distance * 0.8));
    const toward = site.other.site;
    current = geodesic(site.point, toward, step);
  }
  if (best && best.distance < 0.06) return best;
  return undefined;
}

function divergent(kind: number): boolean {
  return kind === BoundaryKind.rift || kind === BoundaryKind.ridge;
}

function fieldAt(seed: number, direction: Vec3): number {
  const warped = domainWarp(seed, direction.x, direction.y, direction.z, {
    amplitude: 0.32,
    frequency: 1.7,
  });
  return ridgedMultifractal(seed ^ FIELD_SALT, warped.x, warped.y, warped.z, {
    octaves: 3,
    frequency: 2.2,
    lacunarity: 2,
    gain: 0.5,
  });
}

function ridgeHeading(seed: number, pos: Vec3, previous: Vec3 | undefined): Vec3 {
  const { east, north } = frameAt(pos);
  const eps = 0.028;
  const dx = fieldAt(seed, geodesic(pos, east, eps)) - fieldAt(seed, geodesic(pos, east, -eps));
  const dy = fieldAt(seed, geodesic(pos, north, eps)) - fieldAt(seed, geodesic(pos, north, -eps));
  let tangent = add(scale(east, -dy), scale(north, dx));
  const len = Math.hypot(tangent.x, tangent.y, tangent.z);
  if (!(len > 1e-6)) tangent = previous ?? east;
  else tangent = scale(tangent, 1 / len);
  if (previous && dot(tangent, previous) < 0) tangent = scale(tangent, -1);
  return tangent;
}

function pathLengthMeters(params: PlanetParams, seed: number, canyonId: number): number {
  const fraction = 0.42 + 0.58 * hashUnit(seed, canyonId * 19 + 2);
  const requested = Math.max(0, params.canyonMaxLength) * fraction;
  // A path longer than this wraps the sphere and meets itself.
  const geographicCap = params.radius * Math.PI * 0.8;
  return Math.min(requested, geographicCap);
}

function stepCount(lengthMeters: number, widthMeters: number): number {
  const step = clamp(widthMeters * 0.9, 1_800, Math.min(14_000, lengthMeters / 8));
  return clamp(Math.round(lengthMeters / Math.max(step, 1)), 6, 28);
}

function traceNoisePath(
  seed: number,
  canyonId: number,
  start: Vec3,
  lengthMeters: number,
  radius: number,
  widthMeters: number,
  meander: number,
  phase: number,
  aboveFloor: (direction: Vec3) => boolean,
): Vec3[] {
  if (!(radius > 0) || !(lengthMeters > 0)) return [];
  const count = stepCount(lengthMeters, widthMeters);
  const step = lengthMeters / radius / count;
  const points: Vec3[] = [start];
  let pos = start;
  let heading = ridgeHeading(seed, pos, undefined);
  const wanderFreq = 2.1 + hashUnit(seed, canyonId * 17 + 3) * 2.4;
  for (let i = 0; i < count; i++) {
    const ridge = ridgeHeading(seed, pos, heading);
    let blended = unitOr(add(scale(heading, 0.64), scale(ridge, 0.36)), heading);
    const traveled = (i + 1) * step;
    const wander =
      Math.sin(traveled * wanderFreq + phase) * meander * 0.65 +
      (hashUnit(seed, canyonId * 100 + i + 1) - 0.5) * meander * 0.22;
    blended = rotateTangent(pos, blended, wander);
    const next = geodesic(pos, blended, step);
    if (!aboveFloor(next)) break;
    points.push(next);
    heading = unitOr(tangentToward(pos, next), blended);
    pos = next;
  }
  return points.length >= 2 ? points : [];
}

function traceBoundaryPath(
  model: PlateModel,
  pairA: number,
  pairB: number,
  start: Vec3,
  strike: Vec3,
  sign: number,
  lengthRad: number,
  meander: number,
  phase: number,
  widthRad: number,
  aboveFloor: (direction: Vec3) => boolean,
): Vec3[] {
  const count = clamp(Math.round(lengthRad / 0.04), 5, 26);
  const step = lengthRad / count;
  const points: Vec3[] = [start];
  let pos = start;
  let tangent = scale(strike, sign);
  for (let i = 0; i < count; i++) {
    const wander = Math.sin(i * 0.62 + phase) * meander * 0.22;
    const guess = geodesic(pos, rotateTangent(pos, tangent, wander), step);
    const site = settle(model, guess, pairA, pairB);
    if (!site || !divergent(site.kind) || !(site.strength > 0.12)) break;
    let next = site.point;
    const offset = Math.sin(i * 0.85 + phase) * meander * Math.min(widthRad * 0.22, step * 0.3);
    if (Math.abs(offset) > 1e-5) {
      const side = cross(next, unitOr(tangentToward(pos, next), tangent));
      const shifted = geodesic(next, side, offset);
      if (aboveFloor(shifted)) next = shifted;
    }
    if (!aboveFloor(next)) break;
    points.push(next);
    tangent = unitOr(tangentToward(pos, next), tangent);
    pos = next;
  }
  return points.length >= 4 ? points : [];
}

interface Draft {
  kind: number;
  points: Vec3[];
}

function tooClose(points: readonly Vec3[], direction: Vec3, minAngle: number): boolean {
  for (const point of points) {
    if (angularDistance(point, direction) < minAngle) return true;
  }
  return false;
}

function fibonacci(index: number, count: number, spin: number): Vec3 {
  const y = 1 - ((index + 0.5) / count) * 2;
  const ring = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = Math.PI * (3 - Math.sqrt(5)) * index + spin;
  return { x: ring * Math.cos(theta), y, z: ring * Math.sin(theta) };
}

function landSampler(params: PlanetParams): (direction: Vec3) => number {
  const bake = getGlobalBake(params);
  const vertical = reliefScale(params.radius);
  return (direction) => bake.sample(direction).height * vertical + terrainHeight(params, direction);
}

function suitable(
  seaRelative: number,
  moisture: number,
  rifted: boolean,
  vertical: number,
): boolean {
  if (!(seaRelative > 80 * vertical)) return false;
  if (rifted) return true;
  if (moisture < 0.46) return true;
  return seaRelative > 420 * vertical && moisture < 0.64;
}

function placeTectonic(
  params: PlanetParams,
  model: PlateModel,
  seed: number,
  budget: number,
  heightAt: (direction: Vec3) => number,
  drafts: Draft[],
  starts: Vec3[],
): void {
  if (budget <= 0) return;
  const sea = effectiveSeaLevel(params);
  const above = (direction: Vec3) => heightAt(direction) > sea + 70 * reliefScale(params.radius);
  const spacing = Math.max(params.canyonWidth * 4, params.canyonMaxLength * 0.35) / params.radius;
  const meander = clamp(params.canyonMeander, 0, 1) * 0.35;
  const widthRad = params.radius > 0 ? params.canyonWidth / params.radius : 0;
  const plates = model.plates;
  let canyonId = drafts.length;
  for (let i = 0; i < plates.length && drafts.length < budget; i++) {
    const a = plates[i];
    if (!a) continue;
    for (let j = i + 1; j < plates.length && drafts.length < budget; j++) {
      const b = plates[j];
      if (!b) continue;
      const frame = bisector(a.site, b.site);
      if (!frame) continue;
      for (const sign of [-1, 1]) {
        let since = spacing;
        let misses = 0;
        for (let stepIndex = 1; stepIndex <= 56 && drafts.length < budget; stepIndex++) {
          const warpedPoint = geodesic(frame.mid, frame.strike, sign * stepIndex * WALK_STEP);
          const site = settle(model, geographicFromWarped(model, warpedPoint), a.id, b.id);
          if (!site || !divergent(site.kind) || !(site.strength > 0.16)) {
            misses += 1;
            if (misses >= 5) break;
            continue;
          }
          misses = 0;
          since += WALK_STEP;
          if (since < spacing) continue;
          if (!above(site.point) || tooClose(starts, site.point, spacing * 0.65)) continue;
          const kind = site.kind === BoundaryKind.ridge ? CanyonKind.trench : CanyonKind.rift;
          const lengthM = pathLengthMeters(params, seed, canyonId);
          const lengthRad = params.radius > 0 ? lengthM / params.radius : 0;
          const phase = hashUnit(seed, canyonId * 13 + 6) * Math.PI * 2;
          const points = traceBoundaryPath(
            model,
            a.id,
            b.id,
            site.point,
            frame.strike,
            sign,
            lengthRad,
            meander,
            phase,
            widthRad,
            above,
          );
          if (points.length < 4) continue;
          drafts.push({ kind, points });
          const start = points[0];
          if (start) starts.push(start);
          since = 0;
          canyonId += 1;
        }
      }
    }
  }
}

function placeErosional(
  params: PlanetParams,
  model: PlateModel,
  seed: number,
  budget: number,
  heightAt: (direction: Vec3) => number,
  drafts: Draft[],
  starts: Vec3[],
): void {
  if (budget <= 0) return;
  const sea = effectiveSeaLevel(params);
  const above = (direction: Vec3) => heightAt(direction) > sea + 50 * reliefScale(params.radius);
  const separation = Math.max(params.canyonWidth * 3.5, 6_000) / Math.max(params.radius, 1);
  const meander = clamp(params.canyonMeander, 0, 1);
  const spin = hashUnit(seed, 4) * Math.PI * 2;
  const candidates: { direction: Vec3; score: number; strict: boolean }[] = [];
  const count = 96;
  const vertical = reliefScale(params.radius);
  for (let i = 0; i < count; i++) {
    const direction = fibonacci(i, count, spin);
    const height = heightAt(direction);
    const seaRelative = height - sea;
    if (!(seaRelative > 80 * vertical)) continue;
    const climate = sampleClimate(params, direction, seaRelative);
    const site = classify(model, direction);
    const rifted = Boolean(
      site && site.kind === BoundaryKind.rift && site.distance < 0.16 && site.strength > 0.12,
    );
    let score = seaRelative / (1_200 * vertical);
    if (climate.moisture < 0.35) score += 3;
    else if (climate.moisture < 0.5) score += 1.1;
    else score -= 0.35;
    if (seaRelative > 500 * vertical) score += 1.4;
    if (rifted) score += 1.6;
    candidates.push({
      direction,
      score,
      strict: suitable(seaRelative, climate.moisture, rifted, vertical),
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.direction.x - b.direction.x);
  const ordered = [
    ...candidates.filter((candidate) => candidate.strict),
    ...candidates.filter((candidate) => !candidate.strict),
  ];
  let canyonId = drafts.length;
  for (const candidate of ordered) {
    if (drafts.length >= budget) return;
    if (tooClose(starts, candidate.direction, separation)) continue;
    const lengthM = pathLengthMeters(params, seed, canyonId);
    if (!(params.radius > 0) || lengthM / params.radius < 0.02) continue;
    const phase = hashUnit(seed, canyonId * 13 + 6) * Math.PI * 2;
    const points = traceNoisePath(
      seed,
      canyonId,
      candidate.direction,
      lengthM,
      params.radius,
      params.canyonWidth,
      meander,
      phase,
      above,
    );
    if (points.length < 2) continue;
    drafts.push({ kind: CanyonKind.erosional, points });
    const start = points[0];
    if (start) starts.push(start);
    canyonId += 1;
  }
}

function buildIndex(params: PlanetParams, drafts: readonly Draft[]): FeatureIndex {
  const seed = (normalizeSeed(params.seed) ^ CANYON_SALT) >>> 0;
  const steepness = clamp(params.canyonWallSteepness, 0, 1);
  const depthLimit = Math.max(0, params.canyonDepth) * reliefScale(params.radius);
  const width = Math.max(0, params.canyonWidth);
  const stamps: CanyonSegment[] = [];
  for (let canyonId = 0; canyonId < drafts.length; canyonId++) {
    const draft = drafts[canyonId];
    if (!draft || stamps.length >= MAX_CANYON_SEGMENTS) break;
    const depth = depthLimit * (0.72 + 0.28 * hashUnit(seed, canyonId * 13 + 8));
    const canyonWidth = width * (0.78 + 0.44 * hashUnit(seed, canyonId * 13 + 9));
    const floorSlope =
      hashUnit(seed, canyonId * 13 + 4) > 0.42 ? hashUnit(seed, canyonId * 13 + 5) : 0;
    const phase = hashUnit(seed, canyonId * 13 + 6) * Math.PI * 2;
    const segments = segmentsFromPath(
      draft.points,
      draft.kind,
      depth,
      canyonWidth,
      steepness,
      floorSlope,
      phase,
      canyonId,
      params.radius,
      stamps.length,
    );
    for (const segment of segments) {
      if (stamps.length >= MAX_CANYON_SEGMENTS) break;
      stamps.push(segment);
    }
  }
  if (stamps.length === 0) return EMPTY_INDEX;
  return createSphereHash(stamps);
}

function generateCanyons(params: PlanetParams): FeatureIndex {
  const count = clamp(Math.round(params.canyonCount), 0, MAX_CANYON_COUNT);
  if (
    count === 0 ||
    !(params.canyonDepth > 0) ||
    !(params.canyonWidth > 0) ||
    !(params.canyonMaxLength > 0) ||
    !(params.radius > 0)
  ) {
    return EMPTY_INDEX;
  }
  const model = createPlateModel(params);
  if (model.plates.length === 0) return EMPTY_INDEX;
  const seed = (normalizeSeed(params.seed) ^ CANYON_SALT) >>> 0;
  const heightAt = landSampler(params);
  const tectonicBudget =
    count <= 1 ? count : Math.min(count - 1, Math.max(1, Math.round(count * 0.4)));
  const drafts: Draft[] = [];
  const starts: Vec3[] = [];
  placeTectonic(params, model, seed, tectonicBudget, heightAt, drafts, starts);
  placeErosional(params, model, seed, count, heightAt, drafts, starts);
  return buildIndex(params, drafts);
}

function coverageAt(
  direction: Vec3,
  segments: readonly CanyonSegment[],
  context: FeatureHeightContext,
): { cut: number; coverage: number; depth: number } {
  const radius = context.params.radius;
  let cut = 0;
  let coverage = 0;
  let depth = 0;
  for (const segment of segments) {
    const hit = hitSegment(segment, direction, radius, context.gridStepMeters);
    if (!hit) continue;
    if (hit.coverage > coverage) coverage = hit.coverage;
    if (hit.cut > cut) {
      cut = hit.cut;
      depth = segment.depth;
    }
  }
  return { cut, coverage, depth };
}

export const canyonLayer: FeatureLayer = {
  id: "canyons",
  order: CANYON_LAYER_ORDER,
  generate: generateCanyons,
  cull(stamp: FeatureStamp, context: FeatureHeightContext): boolean {
    return canyonLod(asCanyon(stamp).width, context.gridStepMeters).fade > 0;
  },
  applyHeight(direction, height, context, nearby): number {
    return applyCanyonList(direction, height, nearbySegments(nearby), context);
  },
  applySurface(direction, context, nearby): FeatureOverride | undefined {
    const hit = coverageAt(direction, nearbySegments(nearby), context);
    if (hit.coverage < 0.12) return undefined;
    return {
      biomeId: biomeIndex("bare_rock"),
      secondaryBiomeId: context.biomeId,
      biomeWeight: clamp(hit.coverage, 0, 1),
      materialId: hit.coverage > 0.28 ? MATERIAL_STRATIFIED : context.materialId,
    };
  },
  mask(direction, nearby, context): number {
    const hit = coverageAt(direction, nearbySegments(nearby), context);
    if (!(hit.depth > 0)) return 0;
    return clamp(hit.cut / hit.depth, 0, 1);
  },
};
