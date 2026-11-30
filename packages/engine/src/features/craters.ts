import { biomeIndex } from "../data/biomes";
import { MATERIAL_BASALT } from "../data/materials";
import type { Vec3 } from "../noise/domainWarp";
import type { PlanetParams } from "../params";
import { createPrng, normalizeSeed } from "../prng";
import { angularDistance, clamp, smoothstep } from "../vec3";
import type {
  FeatureHeightContext,
  FeatureIndex,
  FeatureLayer,
  FeatureOverride,
  FeatureStamp,
} from "./layer";
import { createSphereHash } from "./sphereHash";

/** Differential size-frequency exponent. Cumulative counts fall as diameter^-2. */
export const CRATER_SIZE_EXPONENT = 3;
/** Craters on the 50 km reference planet at density 1, before the cap. */
export const CRATER_REFERENCE_COUNT = 2000;
export const CRATER_REFERENCE_RADIUS = 50_000;
/** A chunk must not walk an unbounded stamp list. */
export const MAX_CRATER_COUNT = 8192;
/** Feature-layer order. Volcanoes and canyons should take 200 and 300. */
export const CRATER_LAYER_ORDER = 100;

const CRATER_SALT = 0x51c7a3e2;
/** A crater smaller than this many grid steps is fully faded. */
const FADE_START_CELLS = 2.25;
/** Fully resolved once the bowl spans this many grid steps. */
const FADE_FULL_CELLS = 7;
/**
 * Faded bowls are widened so the dimple covers more than one vertex.
 * The index stores this maximum so a coarse sample still finds the stamp.
 */
const BROADEN_SPAN = 1.35;
const MAX_BROADEN = 1 + BROADEN_SPAN;
/** A newer crater this large, relative to the one under it, replaces that bowl. */
const CUT_SCALE = 0.75;

export interface Crater extends FeatureStamp {
  /** Rim-to-rim diameter, meters. */
  readonly diameter: number;
  /** Angular rim radius, radians. */
  readonly rimAngle: number;
  /** Floor depth below the pre-impact surface, meters. Already degraded. */
  readonly depth: number;
  /** Rim crest above the pre-impact surface, meters. Already degraded. */
  readonly rim: number;
  /** Ejecta ends at this multiple of the rim radius. Always greater than 1. */
  readonly ejectaOuter: number;
  readonly complex: boolean;
}

export interface CraterStampInput {
  id: number;
  direction: Vec3;
  age: number;
  diameter: number;
  depth: number;
  rim: number;
  ejectaOuter: number;
  complex: boolean;
  planetRadius: number;
}

export function craterCount(params: PlanetParams): number {
  if (!(params.craterDensity > 0) || !(params.radius > 0)) return 0;
  const scale = (params.radius / CRATER_REFERENCE_RADIUS) ** 2;
  const count = Math.round(params.craterDensity * CRATER_REFERENCE_COUNT * scale);
  if (count <= 0) return 0;
  return Math.min(MAX_CRATER_COUNT, count);
}

/** Diameter above which a crater has a flat floor and a central peak. */
export function complexCraterDiameter(params: PlanetParams): number {
  const min = Math.min(params.craterMinSize, params.craterMaxSize);
  const max = Math.max(params.craterMinSize, params.craterMaxSize);
  return Math.min(max, Math.max(min * 6, max * 0.28));
}

export function craterStamp(input: CraterStampInput): Crater {
  const rimAngle = input.planetRadius > 0 ? input.diameter / (2 * input.planetRadius) : 0;
  const outer = Math.max(input.ejectaOuter, 1.01);
  const influence = Math.min(Math.PI, rimAngle * outer * MAX_BROADEN);
  return {
    id: input.id,
    direction: input.direction,
    influence,
    age: clamp(input.age, 0, 1),
    diameter: input.diameter,
    rimAngle,
    depth: input.depth,
    rim: input.rim,
    ejectaOuter: outer,
    complex: input.complex,
  };
}

/**
 * Radial displacement of one crater, meters, relative to a flat pre-impact
 * surface. `t` is distance / rim radius. 0 outside the ejecta.
 * Value and derivative match at the center, the rim crest, and the ejecta edge
 * so overlapping stamps cannot open a crack.
 */
export function craterProfile(
  t: number,
  complex: boolean,
  depth: number,
  rim: number,
  ejectaOuter: number,
): number {
  if (!(t >= 0) || t >= ejectaOuter) return 0;
  if (t <= 1) return complex ? complexInterior(t, depth, rim) : simpleInterior(t, depth, rim);
  const span = ejectaOuter - 1;
  if (!(span > 0)) return 0;
  const u = (t - 1) / span;
  return rim * (1 - smoothstep(0, 1, u));
}

function simpleInterior(t: number, depth: number, rim: number): number {
  return -depth + (depth + rim) * smoothstep(0, 1, t);
}

function complexInterior(t: number, depth: number, rim: number): number {
  const floorEnd = 0.4;
  const peakWidth = 0.18;
  const floor = -depth;
  if (t <= floorEnd) {
    if (t >= peakWidth) return floor;
    const s = t / peakWidth;
    const peak = depth * 0.32 * (1 - s * s) ** 2;
    return floor + peak;
  }
  const u = (t - floorEnd) / (1 - floorEnd);
  return floor + (rim - floor) * smoothstep(0, 1, u);
}

/** 0 when the bowl is smaller than the grid, 1 when it is fully resolved. */
export function craterLodFade(diameter: number, gridStepMeters: number | undefined): number {
  if (gridStepMeters === undefined || !(gridStepMeters > 0)) return 1;
  const cells = diameter / gridStepMeters;
  if (cells <= FADE_START_CELLS) return 0;
  if (cells >= FADE_FULL_CELLS) return 1;
  const t = Math.log(cells / FADE_START_CELLS) / Math.log(FADE_FULL_CELLS / FADE_START_CELLS);
  return t * t * (3 - 2 * t);
}

function asCrater(stamp: FeatureStamp): Crater {
  return stamp as Crater;
}

interface Footprint {
  t: number;
  fade: number;
}

function footprint(
  crater: Crater,
  direction: Vec3,
  gridStepMeters: number | undefined,
): Footprint | undefined {
  const fade = craterLodFade(crater.diameter, gridStepMeters);
  if (fade <= 0 || !(crater.rimAngle > 0)) return undefined;
  const dist = angularDistance(direction, crater.direction);
  const rim = crater.rimAngle * (1 + (1 - fade) * BROADEN_SPAN);
  if (!(rim > 0) || dist >= rim * crater.ejectaOuter) return undefined;
  return { t: dist / rim, fade };
}

/**
 * Apply stamps oldest first.
 * A newer crater that is nearly as large as the bowl under it replaces that
 * bowl, so two overlapping excavations do not add their depths. A smaller
 * newer crater only dents the surface it landed on, which keeps a fresh pit
 * in an older floor instead of filling the floor back in.
 */
export function applyCraterList(
  direction: Vec3,
  height: number,
  craters: readonly Crater[],
  context: FeatureHeightContext,
): number {
  if (craters.length === 0) return height;
  const ordered =
    craters.length === 1 ? craters : [...craters].sort((a, b) => b.age - a.age || a.id - b.id);
  const base = context.baseHeight;
  let h = height;
  let ownerDiameter = 0;
  for (const crater of ordered) {
    const foot = footprint(crater, direction, context.gridStepMeters);
    if (!foot) continue;
    const shape = craterProfile(
      foot.t,
      crater.complex,
      crater.depth,
      crater.rim,
      crater.ejectaOuter,
    );
    const scaled = shape * foot.fade;
    if (foot.t >= 1) {
      h += scaled;
      continue;
    }
    if (crater.diameter >= ownerDiameter * CUT_SCALE) {
      const own = (1 - foot.t) * (1 - foot.t);
      const added = h + scaled;
      const replaced = base + scaled;
      h = added * (1 - own) + replaced * own;
      if (foot.t < 0.5) ownerDiameter = crater.diameter;
    } else {
      h += scaled;
    }
  }
  return h;
}

function craterCoverage(crater: Crater, foot: Footprint): number {
  return (1 - smoothstep(0.12, crater.ejectaOuter, foot.t)) * foot.fade;
}

function sampleDiameter(random: () => number, min: number, max: number): number {
  if (!(max > min)) return min;
  const beta = 1 - CRATER_SIZE_EXPONENT;
  const low = min ** beta;
  const high = max ** beta;
  return (low + random() * (high - low)) ** (1 / beta);
}

function randomDirection(rng: {
  next: () => number;
  nextFloat: (min: number, max: number) => number;
}): Vec3 {
  const y = rng.nextFloat(-1, 1);
  const theta = rng.next() * Math.PI * 2;
  const ring = Math.sqrt(Math.max(0, 1 - y * y));
  return { x: ring * Math.cos(theta), y, z: ring * Math.sin(theta) };
}

function degradation(age: number): { depthScale: number; rimScale: number; ejectaScale: number } {
  const fresh = 1 - clamp(age, 0, 1);
  return {
    depthScale: 0.2 + 0.8 * fresh ** 0.6,
    rimScale: 0.08 + 0.92 * fresh ** 1.15,
    ejectaScale: fresh ** 1.35,
  };
}

const EMPTY_INDEX: FeatureIndex = {
  stamps: [],
  query: () => [],
};

function generateCraters(params: PlanetParams): FeatureIndex {
  const count = craterCount(params);
  if (count === 0 || !(params.radius > 0)) return EMPTY_INDEX;
  const minSize = Math.min(params.craterMinSize, params.craterMaxSize);
  const maxSize = Math.max(params.craterMinSize, params.craterMaxSize);
  const threshold = complexCraterDiameter(params);
  const depthRatio = Math.max(params.craterDepthRatio, 0);
  const rimFraction = clamp(params.craterRim, 0, 1);
  const rng = createPrng((normalizeSeed(params.seed) ^ CRATER_SALT) >>> 0);
  const stamps: Crater[] = [];
  for (let id = 0; id < count; id++) {
    const diameter = sampleDiameter(() => rng.next(), minSize, maxSize);
    const age = clamp(rng.next() ** params.craterAge, 0, 1);
    const worn = degradation(age);
    const fullDepth = diameter * depthRatio;
    stamps.push(
      craterStamp({
        id,
        direction: randomDirection(rng),
        age,
        diameter,
        depth: fullDepth * worn.depthScale,
        rim: fullDepth * rimFraction * worn.rimScale,
        ejectaOuter: 1.12 + 0.55 * worn.ejectaScale,
        complex: diameter >= threshold,
        planetRadius: params.radius,
      }),
    );
  }
  return createSphereHash(stamps);
}

function nearbyCraters(nearby: readonly FeatureStamp[]): readonly Crater[] {
  return nearby as readonly Crater[];
}

export const craterLayer: FeatureLayer = {
  id: "craters",
  order: CRATER_LAYER_ORDER,
  generate: generateCraters,
  minQueryInfluence(context: FeatureHeightContext): number {
    const step = context.gridStepMeters;
    const radius = context.params.radius;
    if (step === undefined || !(step > 0) || !(radius > 0)) return 0;
    return ((FADE_START_CELLS * step) / (2 * radius)) * 1.05;
  },
  cull(stamp: FeatureStamp, context: FeatureHeightContext): boolean {
    return craterLodFade(asCrater(stamp).diameter, context.gridStepMeters) > 0;
  },
  applyHeight(direction, height, context, nearby): number {
    return applyCraterList(direction, height, nearbyCraters(nearby), context);
  },
  applySurface(direction, context, nearby): FeatureOverride | undefined {
    let weight = 0;
    for (const crater of nearbyCraters(nearby)) {
      const foot = footprint(crater, direction, context.gridStepMeters);
      if (!foot) continue;
      weight = Math.max(weight, craterCoverage(crater, foot));
    }
    if (weight < 0.04) return undefined;
    return {
      biomeId: biomeIndex("bare_rock"),
      secondaryBiomeId: context.biomeId,
      biomeWeight: Math.min(1, weight),
      materialId: weight > 0.45 ? MATERIAL_BASALT : context.materialId,
    };
  },
  mask(direction, nearby, context): number {
    let weight = 0;
    for (const crater of nearbyCraters(nearby)) {
      const foot = footprint(crater, direction, context.gridStepMeters);
      if (!foot) continue;
      weight = Math.max(weight, craterCoverage(crater, foot));
    }
    return weight;
  },
};

/** Meters of crater relief the camera and skirts should leave room for. */
export function craterReliefMeters(params: PlanetParams): number {
  if (!(params.craterDensity > 0)) return 0;
  const diameter = Math.max(params.craterMinSize, params.craterMaxSize);
  const depth = diameter * Math.max(params.craterDepthRatio, 0);
  return depth + depth * Math.max(params.craterRim, 0);
}
