import { biomeIndex } from "../data/biomes";
import { MATERIAL_BASALT, MATERIAL_LAVA } from "../data/materials";
import type { Vec3 } from "../noise/domainWarp";
import type { PlanetParams } from "../params";
import { normalizeSeed } from "../prng";
import { terrainHeight } from "../terrain";
import { tectonicFieldSource } from "../tectonics/fields";
import {
  BoundaryKind,
  CrustKind,
  assignPlate,
  createPlateModel,
  findNeighborhood,
  plateVelocity,
  warpDirection,
  writeBoundary,
} from "../tectonics/plates";
import type { Plate, PlateModel } from "../tectonics/plates";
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

/** Feature-layer order. Canyons should take 300. */
export const VOLCANO_LAYER_ORDER = 200;
/** A chunk must not walk an unbounded stamp list. */
export const MAX_VOLCANO_COUNT = 4096;
/**
 * Subduction arc lobe, radians from the trench. Same interval as the
 * tectonic uplift arc, so cones sit on the overriding-plate belt.
 */
export const VOLCANO_ARC_START = 0.04;
export const VOLCANO_ARC_END = 0.28;
/** Activity at or above this is erupting: lava, and the bright debug band. */
export const VOLCANO_ACTIVE = 0.58;

export const VolcanoKind = {
  arc: 0,
  hotspot: 1,
  ridge: 2,
} as const;

export const VolcanoShape = {
  strato: 0,
  shield: 1,
} as const;

/** Meters between edifices on the 50 km reference planet at density 1. */
const ARC_SPACING_M = 15_000;
const RIDGE_SPACING_M = 28_000;
const CHAIN_SPACING_M = 11_000;
const VOLCANO_SALT = 0x6f6c7663;
/** A cone smaller than this many grid steps is fully faded. */
const FADE_START_CELLS = 2.25;
/** Fully resolved once the base spans this many grid steps. */
const FADE_FULL_CELLS = 7;
/**
 * Faded cones are widened so the swell covers more than one vertex.
 * The index stores this maximum so a coarse sample still finds the stamp.
 */
const BROADEN_SPAN = 1.35;
const MAX_BROADEN = 1 + BROADEN_SPAN;
const STRATO_STEEP = 2.35;
const SHIELD_STEEP = 0.72;
const WALK_STEP = 0.04;
const ARC_CENTER = (VOLCANO_ARC_START + VOLCANO_ARC_END) * 0.5;

const Y_AXIS: Vec3 = { x: 0, y: 1, z: 0 };
const X_AXIS: Vec3 = { x: 1, y: 0, z: 0 };

export interface LavaFlow {
  readonly points: readonly Vec3[];
  /** Half-width of the channel, radians. */
  readonly width: number;
  /** Crest thickness above the pre-flow surface, meters. */
  readonly thickness: number;
}

export interface Volcano extends FeatureStamp {
  readonly kind: number;
  readonly shape: number;
  /** Peak height above the pre-volcano surface, meters. Already eroded. */
  readonly height: number;
  readonly baseMeters: number;
  /** Angular base radius, radians. */
  readonly baseAngle: number;
  /** Summit crater or caldera radius as a fraction of the base. 0 is a closed peak. */
  readonly lip: number;
  /** Height factor at the crater center. 1 is a peak with no pit. */
  readonly floor: number;
  /** Exponent on the flank. Above 1 is a stratovolcano; below 1 is a shield. */
  readonly steep: number;
  /** 0 extinct, 1 erupting. The debug mask splits on {@link VOLCANO_ACTIVE}. */
  readonly activity: number;
  /** Hotspot that built the chain, or -1. */
  readonly hotspotId: number;
  /** 0 is the active end, on the hotspot. Higher indexes are older. */
  readonly chainIndex: number;
  readonly flows: readonly LavaFlow[];
}

export interface VolcanoStampInput {
  id: number;
  direction: Vec3;
  age: number;
  kind: number;
  shape: number;
  height: number;
  baseMeters: number;
  lip: number;
  floor: number;
  steep: number;
  hotspotId: number;
  chainIndex: number;
  flows: readonly LavaFlow[];
  planetRadius: number;
}

/** 0 at age 0, falling to 0 by age 0.62. Older than that is extinct. */
export function volcanoActivity(age: number): number {
  return clamp(1 - clamp(age, 0, 1) / 0.62, 0, 1);
}

export function volcanoStamp(input: VolcanoStampInput): Volcano {
  const radius = input.planetRadius;
  const baseMeters = Math.max(0, input.baseMeters);
  const baseAngle = radius > 0 ? Math.min(baseMeters / radius, 1.2) : 0;
  let reach = baseAngle * MAX_BROADEN;
  for (const flow of input.flows) {
    for (const point of flow.points) {
      reach = Math.max(reach, angularDistance(input.direction, point) + flow.width * MAX_BROADEN);
    }
  }
  return {
    id: input.id,
    direction: input.direction,
    influence: Math.min(Math.PI * 0.9, reach),
    age: clamp(input.age, 0, 1),
    kind: input.kind,
    shape: input.shape,
    height: Math.max(0, input.height),
    baseMeters,
    baseAngle,
    lip: clamp(input.lip, 0, 0.7),
    floor: clamp(input.floor, 0, 1),
    steep: Math.max(input.steep, 0.55),
    activity: volcanoActivity(input.age),
    hotspotId: input.hotspotId,
    chainIndex: input.chainIndex,
    flows: input.flows,
  };
}

/**
 * Height factor of one cone. `t` is distance / base radius.
 * 0 outside the base. The value and the radial derivative are 0 at the
 * center of a closed peak, at the crater lip, and at the base, so a cone
 * meets the ground and its own crater without a step.
 * `steep` above 1 drops off fast (stratovolcano). Below 1 holds height
 * out toward the base (shield).
 */
export function volcanoProfile(t: number, lip: number, floor: number, steep: number): number {
  if (!(t >= 0) || t >= 1) return 0;
  const power = Math.max(steep, 0.55);
  const lipT = lip <= 0 ? 0 : Math.min(lip, 0.7);
  const floorH = clamp(floor, 0, 0.95);
  if (lipT <= 1e-4) {
    const s = smoothstep(0, 1, t);
    return (1 - s) ** power;
  }
  if (t <= lipT) {
    const u = t / lipT;
    return floorH + (1 - floorH) * smoothstep(0, 1, u);
  }
  const u = (t - lipT) / (1 - lipT);
  const s = smoothstep(0, 1, u);
  return (1 - s) ** power;
}

/**
 * Cross-section of a lava channel. `u` is 0 on the centerline and 1 at the edge.
 * The center sits below the levees and the edge is 0, so the deposit reads as
 * a channel and still meets the ground.
 */
export function lavaChannelProfile(u: number): number {
  if (!(u >= 0) || u >= 1) return 0;
  const edge = 1 - smoothstep(0.62, 1, u);
  return edge * (0.42 + 0.58 * smoothstep(0, 0.38, u));
}

/** Along-track fade. 1 at the breach, 0 at the toe, flat at both ends. */
export function lavaAlongProfile(s: number): number {
  if (!(s >= 0) || s >= 1) return 0;
  return 1 - smoothstep(0.18, 1, s);
}

/** 0 when the base is smaller than the grid, 1 when it is fully resolved. */
export function volcanoLodFade(baseMeters: number, gridStepMeters: number | undefined): number {
  if (gridStepMeters === undefined || !(gridStepMeters > 0)) return 1;
  const cells = (baseMeters * 2) / gridStepMeters;
  if (cells <= FADE_START_CELLS) return 0;
  if (cells >= FADE_FULL_CELLS) return 1;
  const t = Math.log(cells / FADE_START_CELLS) / Math.log(FADE_FULL_CELLS / FADE_START_CELLS);
  return t * t * (3 - 2 * t);
}

interface Site {
  kind: number;
  strength: number;
  distance: number;
  owner: Plate;
  other: Plate;
  ownerSubducts: boolean;
  point: Vec3;
}

interface Draft {
  kind: number;
  direction: Vec3;
  hotspotId: number;
  chainIndex: number;
  crust: number;
}

function hashUnit(seed: number, n: number): number {
  let x = (normalizeSeed(seed) ^ Math.imul(n + 1, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  x = (x ^ (x >>> 16)) >>> 0;
  return x / 4294967296;
}

function youthOf(activity: number): number {
  if (!Number.isFinite(activity) || activity <= 0) return 0;
  return Math.min(1, activity / 2);
}

function spacingRadians(meters: number, radius: number, density: number): number {
  if (!(radius > 0) || !(density > 0)) return Math.PI;
  return meters / (radius * density);
}

function copyPoint(point: Vec3): Vec3 {
  return { x: point.x, y: point.y, z: point.z };
}

function geodesic(origin: Vec3, tangent: Vec3, angle: number): Vec3 {
  const radial = dot(tangent, origin);
  const flat = sub(tangent, scale(origin, radial));
  const len = Math.hypot(flat.x, flat.y, flat.z);
  if (!(len > 1e-8)) return copyPoint(origin);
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

/**
 * Geographic point whose warped image lands on `target`.
 * Plate boundaries are classified after the domain warp, so a cone placed on
 * the unwarped bisector would miss the belt the debug view draws.
 */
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
    ownerSubducts: boundary.aSubducts,
    point: copyPoint(point),
  };
}

function samePair(site: Site, a: number, b: number): boolean {
  return (
    (site.owner.id === a && site.other.id === b) || (site.owner.id === b && site.other.id === a)
  );
}

/** Pull a guess onto the pair's boundary. Inverse warp gets most of the way. */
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
    const toward = site.distance > 0 ? site.other.site : site.owner.site;
    current = geodesic(site.point, toward, step);
  }
  if (best && best.distance < 0.06) return best;
  return undefined;
}

function tooClose(drafts: readonly Draft[], direction: Vec3, minAngle: number): boolean {
  for (const draft of drafts) {
    if (angularDistance(draft.direction, direction) < minAngle) return true;
  }
  return false;
}

function placeHotspotChains(
  params: PlanetParams,
  model: PlateModel,
  drafts: Draft[],
  separation: number,
): void {
  const youth = youthOf(params.volcanicActivity);
  const spacing = spacingRadians(CHAIN_SPACING_M, params.radius, params.volcanoDensity);
  for (const hotspot of model.hotspots) {
    if (drafts.length >= MAX_VOLCANO_COUNT) return;
    const plate = assignPlate(model.plates, hotspot.site, model.warpSeed, model.warpAmount);
    const velocity = plateVelocity(plate, hotspot.site);
    const speed = Math.hypot(velocity.x, velocity.y, velocity.z);
    const reach =
      speed > 1e-4 ? Math.min(1.25, Math.max(spacing * 1.05, speed * (2.2 + 2.4 * youth))) : 0;
    const extra = reach > 0 ? Math.min(8, Math.floor(reach / spacing)) : 0;
    const count = 1 + extra;
    for (let index = 0; index < count; index++) {
      if (drafts.length >= MAX_VOLCANO_COUNT) return;
      const direction =
        index === 0 || !(speed > 1e-4)
          ? copyPoint(hotspot.site)
          : geodesic(hotspot.site, velocity, index * spacing);
      if (tooClose(drafts, direction, separation)) continue;
      drafts.push({
        kind: VolcanoKind.hotspot,
        direction,
        hotspotId: hotspot.id,
        chainIndex: index,
        crust: plate.crust,
      });
    }
  }
}

function tryPlaceArc(
  model: PlateModel,
  trench: Site,
  drafts: Draft[],
  separation: number,
): boolean {
  if (trench.kind !== BoundaryKind.subduction || !(trench.strength > 0.2)) return false;
  if (drafts.length >= MAX_VOLCANO_COUNT) return false;
  const overriding = trench.ownerSubducts ? trench.other : trench.owner;
  const site = geodesic(trench.point, overriding.site, ARC_CENTER);
  const check = classify(model, site);
  if (!check || check.kind !== BoundaryKind.subduction || check.ownerSubducts) return false;
  if (check.distance < VOLCANO_ARC_START * 0.7 || check.distance > VOLCANO_ARC_END * 1.15) {
    return false;
  }
  if (!(check.strength > 0.12)) return false;
  if (tooClose(drafts, check.point, separation)) return false;
  drafts.push({
    kind: VolcanoKind.arc,
    direction: check.point,
    hotspotId: -1,
    chainIndex: 0,
    crust: check.owner.crust,
  });
  return true;
}

function tryPlaceRidge(site: Site, drafts: Draft[], separation: number): boolean {
  if (site.kind !== BoundaryKind.ridge || !(site.strength > 0.2)) return false;
  if (site.distance > 0.05) return false;
  if (drafts.length >= MAX_VOLCANO_COUNT) return false;
  if (site.owner.crust !== CrustKind.oceanic || site.other.crust !== CrustKind.oceanic) {
    return false;
  }
  if (tooClose(drafts, site.point, separation)) return false;
  drafts.push({
    kind: VolcanoKind.ridge,
    direction: site.point,
    hotspotId: -1,
    chainIndex: 0,
    crust: CrustKind.oceanic,
  });
  return true;
}

function pairMeets(
  model: PlateModel,
  a: Plate,
  b: Plate,
  frame: { mid: Vec3; strike: Vec3 },
): boolean {
  for (const theta of [0, 0.35, -0.35, 0.75, -0.75]) {
    const warpedPoint = geodesic(frame.mid, frame.strike, theta);
    const geographic = geographicFromWarped(model, warpedPoint);
    const site = classify(model, geographic);
    if (site && samePair(site, a.id, b.id) && site.distance < 0.2 && site.strength > 0.12) {
      return true;
    }
  }
  return false;
}

function traceBoundary(
  params: PlanetParams,
  model: PlateModel,
  a: Plate,
  b: Plate,
  drafts: Draft[],
  separation: number,
): void {
  const frame = bisector(a.site, b.site);
  if (!frame || !pairMeets(model, a, b, frame)) return;
  const arcSpacing = spacingRadians(ARC_SPACING_M, params.radius, params.volcanoDensity);
  const ridgeSpacing = spacingRadians(RIDGE_SPACING_M, params.radius, params.volcanoDensity);
  for (const sign of [-1, 1]) {
    let arcTravel = arcSpacing;
    let ridgeTravel = ridgeSpacing;
    let misses = 0;
    for (let stepIndex = 1; stepIndex <= 80; stepIndex++) {
      const warpedPoint = geodesic(frame.mid, frame.strike, sign * stepIndex * WALK_STEP);
      const site = settle(model, geographicFromWarped(model, warpedPoint), a.id, b.id);
      if (!site) {
        misses += 1;
        if (misses >= 4) break;
        continue;
      }
      misses = 0;
      if (site.kind === BoundaryKind.subduction) {
        arcTravel += WALK_STEP;
        if (arcTravel >= arcSpacing && tryPlaceArc(model, site, drafts, separation)) arcTravel = 0;
      } else if (site.kind === BoundaryKind.ridge) {
        ridgeTravel += WALK_STEP;
        if (ridgeTravel >= ridgeSpacing && tryPlaceRidge(site, drafts, separation)) ridgeTravel = 0;
      }
      if (drafts.length >= MAX_VOLCANO_COUNT) return;
    }
  }
}

function placeBoundaries(
  params: PlanetParams,
  model: PlateModel,
  drafts: Draft[],
  separation: number,
): void {
  const plates = model.plates;
  for (let i = 0; i < plates.length; i++) {
    const a = plates[i];
    if (!a) continue;
    for (let j = i + 1; j < plates.length; j++) {
      const b = plates[j];
      if (!b) continue;
      traceBoundary(params, model, a, b, drafts, separation);
      if (drafts.length >= MAX_VOLCANO_COUNT) return;
    }
  }
}

function shapeFor(seed: number, id: number, draft: Draft): number {
  if (draft.kind === VolcanoKind.ridge) return VolcanoShape.shield;
  if (draft.kind === VolcanoKind.hotspot) {
    return draft.crust === CrustKind.oceanic ? VolcanoShape.shield : VolcanoShape.strato;
  }
  return hashUnit(seed, id * 5 + 2) < 0.2 ? VolcanoShape.shield : VolcanoShape.strato;
}

function lipFor(
  seed: number,
  id: number,
  age: number,
  calderaChance: number,
): { lip: number; floor: number } {
  const roll = hashUnit(seed, id * 3 + 1);
  const chance = clamp(calderaChance, 0, 1);
  let lip = 0;
  let floor = 1;
  if (roll < chance) {
    lip = 0.24 + 0.16 * hashUnit(seed, id * 3 + 2);
    floor = 0.18 + 0.22 * hashUnit(seed, id * 3 + 3);
  } else if (roll < chance + 0.5) {
    lip = 0.07 + 0.05 * hashUnit(seed, id * 3 + 4);
    floor = 0.62 + 0.18 * hashUnit(seed, id * 3 + 5);
  }
  const filled = clamp(age * 1.15, 0, 1);
  lip *= 1 - filled;
  if (lip < 0.03) return { lip: 0, floor: 1 };
  return { lip, floor };
}

function heightAt(
  params: PlanetParams,
  source: ReturnType<typeof tectonicFieldSource>,
  buffer: Float64Array,
  direction: Vec3,
): number {
  source.write(direction, buffer, 0);
  return (buffer[0] ?? 0) + terrainHeight(params, direction);
}

function downhillHeading(origin: Vec3, angle: number, measure: (direction: Vec3) => number): Vec3 {
  const axis = Math.abs(origin.y) < 0.85 ? Y_AXIS : X_AXIS;
  const east = normalize(cross(axis, origin));
  const north = cross(origin, east);
  let best = east;
  let bestHeight = Infinity;
  for (let i = 0; i < 8; i++) {
    const theta = (i / 8) * Math.PI * 2;
    const tangent = add(scale(east, Math.cos(theta)), scale(north, Math.sin(theta)));
    const sample = geodesic(origin, tangent, angle);
    const height = measure(sample);
    if (height < bestHeight) {
      bestHeight = height;
      best = tangent;
    }
  }
  return best;
}

function walkFlow(
  origin: Vec3,
  startAngle: number,
  heading: Vec3,
  lengthRad: number,
  measure: (direction: Vec3) => number,
  slack: number,
): Vec3[] {
  if (!(lengthRad > 0) || !(startAngle >= 0)) return [];
  const steps = Math.min(14, Math.max(3, Math.ceil(lengthRad / Math.max(lengthRad / 10, 0.02))));
  const step = lengthRad / steps;
  const points: Vec3[] = [];
  let position = geodesic(origin, heading, startAngle);
  points.push(position);
  let previous = measure(position);
  let tangent = heading;
  for (let i = 0; i < steps; i++) {
    let best: Vec3 | undefined;
    let bestHeight = Infinity;
    for (const delta of [-0.8, -0.35, 0, 0.35, 0.8]) {
      const next = geodesic(position, rotateTangent(position, tangent, delta), step);
      const height = measure(next);
      if (height < bestHeight) {
        bestHeight = height;
        best = next;
      }
    }
    if (!best || bestHeight > previous + slack) break;
    points.push(best);
    tangent = tangentToward(position, best);
    position = best;
    previous = bestHeight;
  }
  return points.length >= 2 ? points : [];
}

function buildFlows(
  params: PlanetParams,
  seed: number,
  id: number,
  direction: Vec3,
  baseAngle: number,
  lip: number,
  activity: number,
  measure: (direction: Vec3) => number,
): LavaFlow[] {
  if (activity < VOLCANO_ACTIVE || !(params.lavaFlowLength > 0) || !(baseAngle > 0)) return [];
  const radius = params.radius;
  const reachMeters = Math.min(Math.max(params.lavaFlowLength, 0), radius * 1.1);
  const reach =
    (reachMeters / radius) * (0.55 + 0.45 * activity) * (0.72 + 0.28 * hashUnit(seed, id * 9 + 1));
  if (!(reach > 0.01)) return [];
  const start = Math.max(baseAngle * Math.max(lip, 0) * 1.25, baseAngle * 0.22);
  const width = clamp(baseAngle * 0.16, radius > 0 ? 0.004 : 0, 0.08);
  const thickness = clamp(reachMeters * 0.012, 25, Math.min(420, radius * 0.008));
  const slack = thickness * 0.45;
  const heading = downhillHeading(direction, start, measure);
  const flows: LavaFlow[] = [];
  const primary = walkFlow(direction, start, heading, reach, measure, slack);
  if (primary.length >= 2) flows.push({ points: primary, width, thickness });
  if (activity > 0.82 && hashUnit(seed, id * 9 + 4) > 0.4) {
    const turn = hashUnit(seed, id * 9 + 6) < 0.5 ? -1.05 : 1.05;
    const secondary = walkFlow(
      direction,
      start,
      rotateTangent(direction, heading, turn),
      reach * 0.62,
      measure,
      slack,
    );
    if (secondary.length >= 2) flows.push({ points: secondary, width: width * 0.8, thickness });
  }
  return flows;
}

function chainTail(drafts: readonly Draft[], hotspotId: number): number {
  let last = 0;
  for (const draft of drafts) {
    if (draft.hotspotId === hotspotId) last = Math.max(last, draft.chainIndex);
  }
  return last;
}

function draftAge(
  seed: number,
  youth: number,
  drafts: readonly Draft[],
  id: number,
  draft: Draft,
): number {
  if (draft.kind === VolcanoKind.hotspot) {
    const head = (1 - youth) * 0.35;
    const last = chainTail(drafts, draft.hotspotId);
    const t = last === 0 ? 0 : draft.chainIndex / last;
    return head + (1 - head) * t;
  }
  const raw = hashUnit(seed, id * 11 + 5);
  return clamp(raw ** (0.4 + youth * 1.7), 0, 1);
}

function buildStamps(params: PlanetParams, model: PlateModel, drafts: readonly Draft[]): Volcano[] {
  const seed = (normalizeSeed(params.seed) ^ VOLCANO_SALT) >>> 0;
  const youth = youthOf(params.volcanicActivity);
  const maxHeight = Math.max(0, params.volcanoMaxHeight);
  const radius = params.radius;
  const source = tectonicFieldSource(params, model);
  const buffer = new Float64Array(8);
  const measure = (direction: Vec3) => heightAt(params, source, buffer, direction);
  const stamps: Volcano[] = [];
  for (let id = 0; id < drafts.length; id++) {
    const draft = drafts[id];
    if (!draft) continue;
    const age = draftAge(seed, youth, drafts, id, draft);
    const shape = shapeFor(seed, id, draft);
    const shapeScale = draft.kind === VolcanoKind.ridge ? 0.22 : 1;
    const freshness = (1 - age) ** 0.65;
    const jitter = 0.94 + 0.06 * hashUnit(seed, id * 11 + 7);
    const height = maxHeight * (0.07 + 0.93 * freshness) * jitter * shapeScale;
    const full = maxHeight * shapeScale;
    const radial = shape === VolcanoShape.shield ? full * 5.4 : full * 2.25;
    const baseMeters = clamp(radial * (0.8 + 0.7 * age), radius * 0.04, radius * 0.7);
    const crater = lipFor(seed, id, age, params.calderaChance);
    const activity = volcanoActivity(age);
    const steep = shape === VolcanoShape.strato ? STRATO_STEEP : SHIELD_STEEP;
    const baseAngle = radius > 0 ? baseMeters / radius : 0;
    const flows = buildFlows(
      params,
      seed,
      id,
      draft.direction,
      baseAngle,
      crater.lip,
      activity,
      measure,
    );
    stamps.push(
      volcanoStamp({
        id,
        direction: draft.direction,
        age,
        kind: draft.kind,
        shape,
        height,
        baseMeters,
        lip: crater.lip,
        floor: crater.floor,
        steep,
        hotspotId: draft.hotspotId,
        chainIndex: draft.chainIndex,
        flows,
        planetRadius: radius,
      }),
    );
  }
  return stamps;
}

const EMPTY_INDEX: FeatureIndex = {
  stamps: [],
  query: () => [],
};

function generateVolcanoes(params: PlanetParams): FeatureIndex {
  if (!(params.volcanoDensity > 0) || !(params.volcanoMaxHeight > 0) || !(params.radius > 0)) {
    return EMPTY_INDEX;
  }
  const model = createPlateModel(params);
  if (model.plates.length === 0) return EMPTY_INDEX;
  const chainSpacing = spacingRadians(CHAIN_SPACING_M, params.radius, params.volcanoDensity);
  const separation = chainSpacing * 0.5;
  const drafts: Draft[] = [];
  placeHotspotChains(params, model, drafts, separation);
  placeBoundaries(params, model, drafts, separation);
  if (drafts.length === 0) return EMPTY_INDEX;
  return createSphereHash(buildStamps(params, model, drafts));
}

function asVolcano(stamp: FeatureStamp): Volcano {
  return stamp as Volcano;
}

function widen(fade: number): number {
  return 1 + (1 - fade) * BROADEN_SPAN;
}

interface ConeHit {
  t: number;
  fade: number;
}

function coneHit(
  volcano: Volcano,
  direction: Vec3,
  gridStepMeters: number | undefined,
): ConeHit | undefined {
  const fade = volcanoLodFade(volcano.baseMeters, gridStepMeters);
  if (fade <= 0 || !(volcano.baseAngle > 0)) return undefined;
  const rim = volcano.baseAngle * widen(fade);
  const distance = angularDistance(direction, volcano.direction);
  if (!(rim > 0) || distance >= rim) return undefined;
  return { t: distance / rim, fade };
}

function coneMeters(volcano: Volcano, hit: ConeHit): number {
  return (
    volcano.height * volcanoProfile(hit.t, volcano.lip, volcano.floor, volcano.steep) * hit.fade
  );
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
  const px = point.x - nx * inv * (point.x * nx * inv + point.y * ny * inv + point.z * nz * inv);
  const py = point.y - ny * inv * (point.x * nx * inv + point.y * ny * inv + point.z * nz * inv);
  const pz = point.z - nz * inv * (point.x * nx * inv + point.y * ny * inv + point.z * nz * inv);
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

interface FlowHit {
  u: number;
  s: number;
  fade: number;
  thickness: number;
}

function flowHit(
  volcano: Volcano,
  direction: Vec3,
  gridStepMeters: number | undefined,
): FlowHit | undefined {
  if (volcano.flows.length === 0) return undefined;
  const fade = volcanoLodFade(volcano.baseMeters, gridStepMeters);
  if (fade <= 0) return undefined;
  const widenBy = widen(fade);
  let best: FlowHit | undefined;
  let bestHeight = 0;
  for (const flow of volcano.flows) {
    const points = flow.points;
    let total = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if (a && b) total += angularDistance(a, b);
    }
    if (!(total > 0)) continue;
    const half = flow.width * widenBy;
    if (!(half > 0)) continue;
    let traveled = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if (!a || !b) continue;
      const span = angularDistance(a, b);
      const hit = segmentDistance(direction, a, b);
      if (hit.distance < half) {
        const s = clamp((traveled + hit.fraction * span) / total, 0, 1);
        const u = hit.distance / half;
        const height = flow.thickness * lavaChannelProfile(u) * lavaAlongProfile(s) * fade;
        if (height > bestHeight) {
          bestHeight = height;
          best = { u, s, fade, thickness: flow.thickness };
        }
      }
      traveled += span;
    }
  }
  return best;
}

function flowMeters(hit: FlowHit): number {
  return hit.thickness * lavaChannelProfile(hit.u) * lavaAlongProfile(hit.s) * hit.fade;
}

export function applyVolcanoList(
  direction: Vec3,
  height: number,
  volcanoes: readonly Volcano[],
  context: FeatureHeightContext,
): number {
  if (volcanoes.length === 0) return height;
  let delta = 0;
  for (const volcano of volcanoes) {
    const cone = coneHit(volcano, direction, context.gridStepMeters);
    if (cone) delta = Math.max(delta, coneMeters(volcano, cone));
    const flow = flowHit(volcano, direction, context.gridStepMeters);
    if (flow) delta = Math.max(delta, flowMeters(flow));
  }
  return height + delta;
}

function nearbyVolcanoes(nearby: readonly FeatureStamp[]): readonly Volcano[] {
  return nearby as readonly Volcano[];
}

function strongest(
  direction: Vec3,
  volcanoes: readonly Volcano[],
  gridStepMeters: number | undefined,
): { coverage: number; activity: number; lake: boolean; flow: number; cone: number } {
  let coverage = 0;
  let activity = 0;
  let lake = false;
  let flow = 0;
  let cone = 0;
  for (const volcano of volcanoes) {
    const hit = coneHit(volcano, direction, gridStepMeters);
    const coneCover = hit ? (1 - smoothstep(0.15, 1, hit.t)) * hit.fade : 0;
    const flowSample = flowHit(volcano, direction, gridStepMeters);
    const flowCover = flowSample
      ? lavaChannelProfile(flowSample.u) * lavaAlongProfile(flowSample.s) * flowSample.fade
      : 0;
    const cover = Math.max(coneCover, flowCover);
    if (cover > coverage) {
      coverage = cover;
      activity = volcano.activity;
      cone = coneCover;
      flow = flowCover;
      lake = Boolean(
        hit &&
        volcano.lip > 0.04 &&
        hit.t < volcano.lip * 0.7 &&
        volcano.activity >= VOLCANO_ACTIVE,
      );
    }
  }
  return { coverage, activity, lake, flow, cone };
}

export const volcanoLayer: FeatureLayer = {
  id: "volcanoes",
  order: VOLCANO_LAYER_ORDER,
  generate: generateVolcanoes,
  minQueryInfluence(context: FeatureHeightContext): number {
    const step = context.gridStepMeters;
    const radius = context.params.radius;
    if (step === undefined || !(step > 0) || !(radius > 0)) return 0;
    return ((FADE_START_CELLS * step) / (2 * radius)) * 1.05;
  },
  cull(stamp: FeatureStamp, context: FeatureHeightContext): boolean {
    return volcanoLodFade(asVolcano(stamp).baseMeters, context.gridStepMeters) > 0;
  },
  applyHeight(direction, height, context, nearby): number {
    return applyVolcanoList(direction, height, nearbyVolcanoes(nearby), context);
  },
  applySurface(direction, context, nearby): FeatureOverride | undefined {
    const hit = strongest(direction, nearbyVolcanoes(nearby), context.gridStepMeters);
    if (hit.coverage < 0.04) return undefined;
    // The channel center sits below the levees, so a modest coverage is still
    // the molten thread rather than the bare flank.
    const fresh = hit.lake || (hit.flow > 0.15 && hit.activity >= VOLCANO_ACTIVE);
    return {
      biomeId: biomeIndex("bare_rock"),
      secondaryBiomeId: context.biomeId,
      biomeWeight: Math.min(1, hit.coverage),
      materialId: fresh ? MATERIAL_LAVA : MATERIAL_BASALT,
    };
  },
  mask(direction, nearby, context): number {
    const hit = strongest(direction, nearbyVolcanoes(nearby), context.gridStepMeters);
    if (hit.coverage < 0.03) return 0;
    // Two bands so one mask value can show both extent and activity.
    // Extinct stays under 0.5. Erupting starts at 0.55. Craters share this
    // mask only where both layers actually overlap.
    if (hit.activity >= VOLCANO_ACTIVE) return 0.55 + 0.45 * hit.coverage;
    return 0.06 + 0.4 * hit.coverage;
  },
};
