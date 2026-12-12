import { CHUNK_GRID_SIZE, chunkGridStepMeters, chunkPatch } from "../chunk";
import type { ChunkData, ChunkRequest } from "../chunk";
import { cubeFacePoint, spherifyCube } from "../cubeSphere";
import { BIOME_COUNT, biomeIndex } from "../data/biomes";
import type { BiomeId } from "../data/biomes";
import { MATERIAL_ICE, MATERIAL_LAVA } from "../data/materials";
import { simplex3 } from "../noise/simplex";
import type { PlanetParams } from "../params";
import { clamp, smoothstep } from "../vec3";

/**
 * Coarser than this carries no instances. The ground shader darkens vegetated
 * biomes instead, so a forest still reads from orbit. The step sits between
 * LOD 7 and LOD 8 on the default planet: every finer tile shares one
 * world-space set, and the empty parent is already behind the draw distance
 * when it splits.
 */
export const SCATTER_MAX_GRID_STEP = 13;

export const SCATTER_KIND_TREE = 0;
export const SCATTER_KIND_SHRUB = 1;
export const SCATTER_KIND_GRASS = 2;
export const SCATTER_KIND_ROCK = 3;
export const SCATTER_KIND_COUNT = 4;

export const SCATTER_FAMILY_BROADLEAF = 0;
export const SCATTER_FAMILY_CONIFER = 1;
export const SCATTER_FAMILY_SAVANNA = 2;
export const SCATTER_FAMILY_SCRUB = 3;
export const SCATTER_FAMILY_SHRUB = 4;
export const SCATTER_FAMILY_TUNDRA = 5;
export const SCATTER_FAMILY_GRASS = 6;
export const SCATTER_FAMILY_ROCK = 7;
export const SCATTER_FAMILY_COUNT = 8;
export const SCATTER_VARIANT_COUNT = 4;

/**
 * Hard cap for one chunk, every kind together. Quality presets draw a
 * prefix of this list; they do not ask the worker for a second layout.
 */
/**
 * Safety stop, not the density control. Placement is a hash per world cell,
 * so a count cap would drop plants a child chunk then draws. The budgets sit
 * above a density-2 tile at the coarsest step that still carries instances.
 */
export const SCATTER_CHUNK_BUDGET = 14_000;

export const SCATTER_KIND_BUDGET = [2_400, 1_800, 3_200, 10_000] as const;

/** Radians. Steeper than this and that kind is not placed. */
export const SCATTER_MAX_SLOPE = [0.58, 0.78, 0.7, 1.15] as const;

/** Meters between candidate cells at density 1. Forests stay a stand; open ground does not. */
const KIND_SPACING_METERS = [18, 16, 11, 16] as const;

/**
 * Grove wavelength in meters. A ground view and a flight of a few tens of
 * meters both need a clump and an opening in the same frame, so the patch
 * is shorter than a long forest belt and longer than one plant.
 */
const COVER_WAVELENGTH = 72;
const COVER_DETAIL = 24;
/** Talus and outcrops, tighter than the tree groves. */
const ROCK_WAVELENGTH = 68;
const ROCK_DETAIL = 24;
const COVER_NOISE_SEED = 0x51a7c3;
const ROCK_NOISE_SEED = 0x9e37b1;

/** Cube-face arc used only to turn spacing into a stable cell count. */
const FACE_ARC = Math.PI / 2;

const SURFACE = CHUNK_GRID_SIZE * CHUNK_GRID_SIZE;

export const SCATTER_QUALITIES = ["low", "medium", "high"] as const;
export type ScatterQuality = (typeof SCATTER_QUALITIES)[number];

export interface ScatterQualityProfile {
  id: ScatterQuality;
  /** Multiplies {@link PlanetParams.scatterRadius}. */
  radiusScale: number;
  /** Keeps instances whose rank is at or below this fraction of 255. */
  budgetScale: number;
  /** Multiplies LOD band distances. */
  lodScale: number;
  /** Multiplies detail-normal strength. */
  detailScale: number;
  grass: boolean;
}

const QUALITY: Record<ScatterQuality, ScatterQualityProfile> = {
  low: {
    id: "low",
    radiusScale: 0.55,
    budgetScale: 0.4,
    lodScale: 0.7,
    detailScale: 0.4,
    grass: false,
  },
  medium: {
    id: "medium",
    radiusScale: 1,
    budgetScale: 0.72,
    lodScale: 1,
    detailScale: 1,
    grass: true,
  },
  high: {
    id: "high",
    radiusScale: 1.4,
    budgetScale: 1,
    lodScale: 1.2,
    detailScale: 1,
    grass: true,
  },
};

export function isScatterQuality(value: string): value is ScatterQuality {
  return value === "low" || value === "medium" || value === "high";
}

export function scatterQualityProfile(quality: ScatterQuality): ScatterQualityProfile {
  return QUALITY[quality];
}

/**
 * Draw an instance when its rank survives the quality budget.
 * Grass is omitted on the low preset even if the chunk stored it, so the
 * worker layout stays a pure function of the chunk.
 */
export function keepScatterInstance(
  rank: number,
  budgetScale: number,
  kind: number,
  grass: boolean,
): boolean {
  if (!grass && kind === SCATTER_KIND_GRASS) return false;
  return rank <= budgetScale * 255;
}

export interface ScatterField {
  request: ChunkRequest;
  positions: Float32Array;
  height: Float32Array;
  seaRelativeHeight: Float32Array;
  slope: Float32Array;
  biomeId: Float32Array;
  materialId: Float32Array;
  moisture: Float32Array;
  riverMask: Float32Array;
  lakeMask: Float32Array;
  glacier: Float32Array;
  waterLevel: Float32Array;
}

export interface ScatterBuffers {
  count: number;
  /** Chunk-local xyz, meters. */
  positions: Float32Array;
  yaw: Float32Array;
  scale: Float32Array;
  /** 0–1, the wind phase. */
  phase: Float32Array;
  kind: Uint8Array;
  family: Uint8Array;
  variant: Uint8Array;
  /** RGB, 0–255. */
  color: Uint8Array;
  /** 0–255. Lower ranks survive a tighter quality budget. */
  rank: Uint8Array;
}

interface Draft {
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  phase: number;
  kind: number;
  family: number;
  variant: number;
  r: number;
  g: number;
  b: number;
  rank: number;
}

export function emptyScatter(): ScatterBuffers {
  return {
    count: 0,
    positions: new Float32Array(0),
    yaw: new Float32Array(0),
    scale: new Float32Array(0),
    phase: new Float32Array(0),
    kind: new Uint8Array(0),
    family: new Uint8Array(0),
    variant: new Uint8Array(0),
    color: new Uint8Array(0),
    rank: new Uint8Array(0),
  };
}

export function chunkAcceptsScatter(params: PlanetParams, request: ChunkRequest): boolean {
  return chunkGridStepMeters(params, request) <= SCATTER_MAX_GRID_STEP;
}

/**
 * Instances for one chunk. Cells are a lattice on the cube face, hashed by
 * seed, face, and cell — not by chunk lod — so a parent and its children
 * place the same plant. Water and over-steep cells contribute nothing.
 * Callers still drop the buffers outside the scatter radius; the list itself
 * does not depend on the camera.
 */
export function scatterFromChunk(chunk: ScatterField, params: PlanetParams): ScatterBuffers {
  const step = gridStep(chunk);
  if (!(step > 0) || step > SCATTER_MAX_GRID_STEP) return emptyScatter();
  if (!(params.vegetationDensity > 0) && !(params.rockDensity > 0)) return emptyScatter();

  const patch = chunkPatch(chunk.request);
  const drafts: Draft[] = [];
  for (let kind = 0; kind < SCATTER_KIND_COUNT; kind += 1) {
    const density = kind === SCATTER_KIND_ROCK ? params.rockDensity : params.vegetationDensity;
    if (!(density > 0)) continue;
    const budget = SCATTER_KIND_BUDGET[kind] ?? 0;
    const spacing = (KIND_SPACING_METERS[kind] ?? 16) / Math.min(Math.max(density, 0.05), 2);
    const cells = cellsAcross(params.radius, spacing);
    const uSpan = cellSpan(patch.u0, patch.u1, cells);
    const vSpan = cellSpan(patch.v0, patch.v1, cells);
    let placed = 0;
    let full = false;
    for (let cellV = vSpan.lo; cellV <= vSpan.hi && placed < budget && !full; cellV += 1) {
      for (let cellU = uSpan.lo; cellU <= uSpan.hi && placed < budget; cellU += 1) {
        if (drafts.length >= SCATTER_CHUNK_BUDGET) {
          full = true;
          break;
        }
        const draft = considerCell(chunk, params, kind, cells, cellU, cellV, patch);
        if (!draft) continue;
        drafts.push(draft);
        placed += 1;
      }
    }
  }
  return pack(drafts);
}

export function scatterFromBuiltChunk(chunk: ChunkData, params: PlanetParams): ScatterBuffers {
  return scatterFromChunk(chunk, params);
}

function pack(drafts: readonly Draft[]): ScatterBuffers {
  const count = drafts.length;
  const positions = new Float32Array(count * 3);
  const yaw = new Float32Array(count);
  const scale = new Float32Array(count);
  const phase = new Float32Array(count);
  const kind = new Uint8Array(count);
  const family = new Uint8Array(count);
  const variant = new Uint8Array(count);
  const color = new Uint8Array(count * 3);
  const rank = new Uint8Array(count);
  for (let index = 0; index < count; index += 1) {
    const draft = drafts[index];
    if (!draft) continue;
    positions[index * 3] = draft.x;
    positions[index * 3 + 1] = draft.y;
    positions[index * 3 + 2] = draft.z;
    yaw[index] = draft.yaw;
    scale[index] = draft.scale;
    phase[index] = draft.phase;
    kind[index] = draft.kind;
    family[index] = draft.family;
    variant[index] = draft.variant;
    color[index * 3] = draft.r;
    color[index * 3 + 1] = draft.g;
    color[index * 3 + 2] = draft.b;
    rank[index] = draft.rank;
  }
  return { count, positions, yaw, scale, phase, kind, family, variant, color, rank };
}

function gridStep(chunk: ScatterField): number {
  if (chunk.positions.length < 6) return 0;
  const dx = (chunk.positions[3] ?? 0) - (chunk.positions[0] ?? 0);
  const dy = (chunk.positions[4] ?? 0) - (chunk.positions[1] ?? 0);
  const dz = (chunk.positions[5] ?? 0) - (chunk.positions[2] ?? 0);
  return Math.hypot(dx, dy, dz);
}

function cellIndex(i: number, j: number): number {
  return j * CHUNK_GRID_SIZE + i;
}

function mixHash(value: number): number {
  let h = value | 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

function scatterHash(parts: readonly number[]): number {
  let h = 0x811c9dc5;
  for (const part of parts) h = mixHash(h ^ (part >>> 0));
  return h >>> 0;
}

function hashUnit(hash: number): number {
  return (hash >>> 0) / 4294967296;
}

function cellsAcross(radius: number, spacing: number): number {
  const face = Math.max(radius, 1) * FACE_ARC;
  return Math.max(1, Math.round(face / Math.max(spacing, 0.25)));
}

function cellSpan(a0: number, a1: number, cells: number): { lo: number; hi: number } {
  const toIndex = (value: number) => ((value + 1) / 2) * cells;
  const lo = Math.max(0, Math.floor(toIndex(a0)));
  const hi = Math.min(cells - 1, Math.floor(toIndex(a1) - 1e-8));
  return { lo, hi };
}

function insidePatch(
  patch: { u0: number; u1: number; v0: number; v1: number },
  u: number,
  v: number,
): boolean {
  if (u < patch.u0 || v < patch.v0) return false;
  const uPast = patch.u1 >= 1 - 1e-7 ? u > patch.u1 + 1e-7 : u >= patch.u1;
  const vPast = patch.v1 >= 1 - 1e-7 ? v > patch.v1 + 1e-7 : v >= patch.v1;
  return !uPast && !vPast;
}

function considerCell(
  chunk: ScatterField,
  params: PlanetParams,
  kind: number,
  cells: number,
  cellU: number,
  cellV: number,
  patch: { u0: number; u1: number; v0: number; v1: number },
): Draft | null {
  const hash = scatterHash([params.seed, chunk.request.face + 1, cellU + 1, cellV + 1, kind + 1]);
  const u = ((cellU + hashUnit(hash)) / cells) * 2 - 1;
  const v = ((cellV + hashUnit(scatterHash([hash, 2]))) / cells) * 2 - 1;
  if (!insidePatch(patch, u, v)) return null;
  const spanU = patch.u1 - patch.u0 || 1;
  const spanV = patch.v1 - patch.v0 || 1;
  const grid = CHUNK_GRID_SIZE - 1;
  const fu = Math.min(grid - 0.001, Math.max(0, ((u - patch.u0) / spanU) * grid));
  const fv = Math.min(grid - 0.001, Math.max(0, ((v - patch.v0) / spanV) * grid));
  const i0 = Math.floor(fu);
  const j0 = Math.floor(fv);
  const i1 = Math.min(CHUNK_GRID_SIZE - 1, i0 + 1);
  const j1 = Math.min(CHUNK_GRID_SIZE - 1, j0 + 1);
  const corners = [cellIndex(i0, j0), cellIndex(i1, j0), cellIndex(i0, j1), cellIndex(i1, j1)];
  if (corners.some((index) => wet(chunk, index))) return null;
  const tx = fu - i0;
  const ty = fv - j0;
  const slope = bilerp(chunk.slope, corners, tx, ty);
  const limit = SCATTER_MAX_SLOPE[kind] ?? 0;
  if (slope > limit) return null;

  const sampleAt = (index: number) => index;
  const moisture = bilerp(chunk.moisture, corners, tx, ty);
  const river = bilerp(chunk.riverMask, corners, tx, ty);
  const lake = bilerp(chunk.lakeMask, corners, tx, ty);
  const glacier = bilerp(chunk.glacier, corners, tx, ty);
  const sea = bilerp(chunk.seaRelativeHeight, corners, tx, ty);
  const anchor = sampleAt(corners[0] ?? 0);
  const biome = Math.round(chunk.biomeId[anchor] ?? 0);
  const material = Math.round(chunk.materialId[anchor] ?? 0);
  if (river > 0.85) return null;
  if (river > 0.62 && kind !== SCATTER_KIND_GRASS) return null;
  if (lake > 0.15 && (kind === SCATTER_KIND_TREE || kind === SCATTER_KIND_ROCK)) return null;

  const family = familyFor(biome, kind);
  const ground = placementFactor(
    kind,
    family,
    biome,
    material,
    slope,
    sea,
    moisture,
    river,
    lake,
    glacier,
  );
  const factor = clumpSuitability(kind, ground, slope, params, chunk.request.face, u, v);
  if (!(factor > 0)) return null;
  const roll = hashUnit(scatterHash([hash, 9]));
  if (roll >= factor) return null;

  const position = bilerpVec(chunk.positions, corners, tx, ty);
  const variantRoll = hashUnit(scatterHash([hash, 4]));
  const scaleRoll = hashUnit(scatterHash([hash, 5]));
  const tint = hashUnit(scatterHash([hash, 6]));
  const color = instanceColor(kind, material, tint);
  let scale = 0.78 + scaleRoll * 0.46;
  if (family === SCATTER_FAMILY_TUNDRA && kind === SCATTER_KIND_TREE) scale *= 0.45;
  if (family === SCATTER_FAMILY_SCRUB) scale *= 0.72;
  return {
    x: position.x,
    y: position.y,
    z: position.z,
    yaw: hashUnit(scatterHash([hash, 3])) * Math.PI * 2,
    scale,
    phase: hashUnit(scatterHash([hash, 7])),
    kind,
    family,
    variant: variantIndex(variantRoll),
    r: color[0],
    g: color[1],
    b: color[2],
    rank: hash & 255,
  };
}

function wet(chunk: ScatterField, index: number): boolean {
  if (index < 0 || index >= SURFACE) return true;
  const sea = chunk.seaRelativeHeight[index] ?? 0;
  if (sea < 0.35) return true;
  const lake = chunk.lakeMask[index] ?? 0;
  if (lake > 0.5) return true;
  const glacier = chunk.glacier[index] ?? 0;
  if (glacier > 0.72) return true;
  const water = chunk.waterLevel[index] ?? Number.NaN;
  const height = chunk.height[index] ?? 0;
  return Number.isFinite(water) && height < water - 0.1;
}

function bilerp(values: Float32Array, corners: readonly number[], tx: number, ty: number): number {
  const a = values[corners[0] ?? 0] ?? 0;
  const b = values[corners[1] ?? 0] ?? 0;
  const c = values[corners[2] ?? 0] ?? 0;
  const d = values[corners[3] ?? 0] ?? 0;
  const ab = a + (b - a) * tx;
  const cd = c + (d - c) * tx;
  return ab + (cd - ab) * ty;
}

function bilerpVec(
  values: Float32Array,
  corners: readonly number[],
  tx: number,
  ty: number,
): { x: number; y: number; z: number } {
  const read = (index: number, axis: number) => values[(index ?? 0) * 3 + axis] ?? 0;
  const mix = (axis: number) => {
    const a = read(corners[0] ?? 0, axis);
    const b = read(corners[1] ?? 0, axis);
    const c = read(corners[2] ?? 0, axis);
    const d = read(corners[3] ?? 0, axis);
    const ab = a + (b - a) * tx;
    const cd = c + (d - c) * tx;
    return ab + (cd - ab) * ty;
  };
  return { x: mix(0), y: mix(1), z: mix(2) };
}

function variantIndex(roll: number): number {
  const index = Math.floor(roll * SCATTER_VARIANT_COUNT);
  return index >= SCATTER_VARIANT_COUNT ? SCATTER_VARIANT_COUNT - 1 : index;
}

/**
 * World position of a cube-face cell, in meters. Parent and child chunks
 * share the cell's `(face, u, v)`, so the grove does not reshuffle on a split.
 */
function surfaceMeters(
  radius: number,
  face: number,
  u: number,
  v: number,
): { x: number; y: number; z: number } {
  const dir = spherifyCube(cubeFacePoint(face, u, v));
  return { x: dir.x * radius, y: dir.y * radius, z: dir.z * radius };
}

function fieldNoise(
  seed: number,
  point: { x: number; y: number; z: number },
  wavelength: number,
  detail: number,
): number {
  const broad = simplex3(seed, point.x / wavelength, point.y / wavelength, point.z / wavelength);
  const fine = simplex3(seed + 0x9e3779b1, point.x / detail, point.y / detail, point.z / detail);
  return broad * 0.78 + fine * 0.22;
}

/**
 * 0 in an opening, 1 inside a tree grove. The same field `scatterFromChunk`
 * uses, so a camera can stand in grass and look at the clump.
 */
export function scatterTreeCover(
  params: Pick<PlanetParams, "seed">,
  point: { x: number; y: number; z: number },
): number {
  const noise = fieldNoise(params.seed + COVER_NOISE_SEED, point, COVER_WAVELENGTH, COVER_DETAIL);
  return smoothstep(0, 0.48, noise);
}

/**
 * Turns a smooth biome suitability into patches. Trees and shrubs clump.
 * Grass fills the openings and only thins where the grove is densest.
 * Rocks cluster, and a slope raises both the floor and the cluster.
 */
function clumpSuitability(
  kind: number,
  suit: number,
  slope: number,
  params: PlanetParams,
  face: number,
  u: number,
  v: number,
): number {
  if (!(suit > 0)) return 0;
  const point = surfaceMeters(params.radius, face, u, v);
  if (kind === SCATTER_KIND_ROCK) {
    const noise = fieldNoise(params.seed + ROCK_NOISE_SEED, point, ROCK_WAVELENGTH, ROCK_DETAIL);
    const cluster = smoothstep(0.08, 0.52, noise);
    const slopeT = smoothstep(0.18, 0.9, slope / (SCATTER_MAX_SLOPE[SCATTER_KIND_ROCK] ?? 1));
    // Slope thickens the outcrops. The floor stays low so a hillside is not a lattice.
    const floor = 0.03 + 0.1 * slopeT;
    const peak = 0.62 + 0.34 * slopeT;
    return clamp(suit * (floor + (peak - floor) * cluster), 0, 1);
  }
  const noise = fieldNoise(params.seed + COVER_NOISE_SEED, point, COVER_WAVELENGTH, COVER_DETAIL);
  if (kind === SCATTER_KIND_GRASS) {
    const core = smoothstep(0.02, 0.58, noise);
    return clamp(suit * (1.12 - 0.9 * core), 0, 1);
  }
  const grove =
    kind === SCATTER_KIND_TREE ? smoothstep(0, 0.48, noise) : smoothstep(-0.32, 0.38, noise);
  if (kind === SCATTER_KIND_TREE) {
    const open = suit >= 0.28 ? Math.min(0.08, suit * 0.12) : suit * 0.04;
    const lifted = suit >= 0.28 ? suit * 1.4 : 0.62 + suit * 1.1;
    const stand = Math.min(suit >= 0.28 ? 0.9 : 0.8, Math.max(open, lifted));
    return clamp(open + (stand - open) * grove, 0, 1);
  }
  const open = suit * 0.42;
  const stand = Math.min(0.8, Math.max(open, suit * 1.15 + 0.03));
  return clamp(open + (stand - open) * grove, 0, 1);
}

/**
 * Suitability in 0–1. Spacing already carries density, so this stays a
 * property of the ground: biome, slope, altitude, moisture, and water.
 */
function placementFactor(
  kind: number,
  family: number,
  biome: number,
  material: number,
  slope: number,
  sea: number,
  moisture: number,
  river: number,
  lake: number,
  glacier: number,
): number {
  if (material === MATERIAL_LAVA) return kind === SCATTER_KIND_ROCK ? 0.2 : 0;
  if (material === MATERIAL_ICE || glacier > 0.45) return kind === SCATTER_KIND_ROCK ? 0.18 : 0;
  const base = biomeWeight(biome, kind);
  if (!(base > 0)) return 0;
  let factor = base;
  if (kind === SCATTER_KIND_ROCK) {
    factor *= 1.1 - 0.55 * clamp(moisture, 0, 1);
    const slopeT = smoothstep(0.25, 0.9, slope / (SCATTER_MAX_SLOPE[SCATTER_KIND_ROCK] ?? 1));
    // A mild slope bias. Clustering into outcrops happens in the clump field.
    factor *= 0.72 + 0.28 * slopeT;
    factor *= 0.85 + 0.15 * smoothstep(400, 2_000, sea);
  } else if (family === SCATTER_FAMILY_SCRUB) {
    factor *= 1.05 - 0.5 * smoothstep(0.15, 0.6, moisture);
  } else if (kind === SCATTER_KIND_GRASS) {
    factor *= 0.4 + 0.6 * smoothstep(0.15, 0.75, moisture);
    factor *= 1 - smoothstep(1_800, 3_200, sea);
    factor *= 1 + 0.85 * smoothstep(0.05, 0.35, river) * (1 - smoothstep(0.55, 0.85, river));
  } else {
    factor *= 0.55 + 0.45 * smoothstep(0.08, 0.62, moisture);
    if (kind === SCATTER_KIND_TREE) factor *= 1 - smoothstep(1_400, 2_800, sea);
    else factor *= 1 - smoothstep(2_200, 3_600, sea);
  }
  if (kind === SCATTER_KIND_TREE) factor *= 1 - smoothstep(0.05, 0.5, river);
  if (kind === SCATTER_KIND_ROCK) factor *= 1 - smoothstep(0.05, 0.4, river);
  if (lake > 0.08 && kind === SCATTER_KIND_SHRUB) factor *= 0.4;
  return clamp(factor, 0, 1);
}

function familyFor(biome: number, kind: number): number {
  if (kind === SCATTER_KIND_ROCK) return SCATTER_FAMILY_ROCK;
  if (kind === SCATTER_KIND_GRASS) return SCATTER_FAMILY_GRASS;
  const tundra = biomeIndex("tundra");
  const alpine = biomeIndex("alpine");
  const ice = biomeIndex("ice_cap");
  const desert = biomeIndex("desert");
  const boreal = biomeIndex("boreal_forest");
  const savanna = biomeIndex("savanna");
  if (kind === SCATTER_KIND_SHRUB) {
    if (biome === desert) return SCATTER_FAMILY_SCRUB;
    if (biome === tundra || biome === alpine || biome === ice) return SCATTER_FAMILY_TUNDRA;
    return SCATTER_FAMILY_SHRUB;
  }
  if (biome === boreal || biome === tundra || biome === alpine) return SCATTER_FAMILY_CONIFER;
  if (biome === savanna) return SCATTER_FAMILY_SAVANNA;
  if (biome === desert) return SCATTER_FAMILY_SCRUB;
  return SCATTER_FAMILY_BROADLEAF;
}

const WEIGHTS = new Float32Array(BIOME_COUNT * SCATTER_KIND_COUNT);

function setWeight(id: BiomeId, tree: number, shrub: number, grass: number, rock: number): void {
  const offset = biomeIndex(id) * SCATTER_KIND_COUNT;
  WEIGHTS[offset] = tree;
  WEIGHTS[offset + 1] = shrub;
  WEIGHTS[offset + 2] = grass;
  WEIGHTS[offset + 3] = rock;
}

setWeight("ocean", 0, 0, 0, 0);
setWeight("ice_cap", 0, 0, 0, 0.35);
setWeight("tundra", 0.04, 0.18, 0.14, 0.7);
setWeight("boreal_forest", 0.5, 0.14, 0.24, 0.46);
setWeight("temperate_forest", 0.55, 0.14, 0.32, 0.42);
setWeight("grassland", 0.1, 0.12, 0.5, 0.48);
setWeight("savanna", 0.08, 0.14, 0.34, 0.46);
setWeight("desert", 0, 0.08, 0.02, 0.78);
setWeight("tropical_rainforest", 0.64, 0.16, 0.24, 0.36);
setWeight("alpine", 0.04, 0.12, 0.08, 0.82);
setWeight("wetland", 0.1, 0.22, 0.4, 0.2);
setWeight("bare_rock", 0, 0.02, 0, 0.95);
setWeight("beach", 0, 0.03, 0.1, 0.38);

function biomeWeight(biome: number, kind: number): number {
  if (biome < 0 || biome >= BIOME_COUNT || kind < 0 || kind >= SCATTER_KIND_COUNT) return 0;
  return WEIGHTS[biome * SCATTER_KIND_COUNT + kind] ?? 0;
}

const MATERIAL_ROCK = [
  [90, 96, 108],
  [150, 132, 118],
  [168, 142, 96],
  [120, 64, 52],
  [90, 70, 64],
  [160, 120, 78],
  [150, 124, 86],
  [180, 176, 168],
  [150, 168, 176],
] as const;

function instanceColor(kind: number, material: number, tint: number): [number, number, number] {
  if (kind === SCATTER_KIND_ROCK) {
    const rgb = MATERIAL_ROCK[material] ?? MATERIAL_ROCK[0];
    const scale = 0.86 + tint * 0.28;
    return [
      Math.round(clamp(rgb[0] * scale, 0, 255)),
      Math.round(clamp(rgb[1] * scale, 0, 255)),
      Math.round(clamp(rgb[2] * scale, 0, 255)),
    ];
  }
  // The mesh already has its species color. A green multiplier here would
  // crush that albedo to black.
  const lift = 0.86 + tint * 0.14;
  const byte = Math.round(clamp(lift, 0, 1) * 255);
  return [byte, byte, byte];
}
