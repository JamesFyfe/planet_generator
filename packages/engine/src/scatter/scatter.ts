import { CHUNK_GRID_SIZE, chunkGridStepMeters } from "../chunk";
import type { ChunkData, ChunkRequest } from "../chunk";
import { BIOME_COUNT, biomeIndex } from "../data/biomes";
import type { BiomeId } from "../data/biomes";
import { MATERIAL_ICE, MATERIAL_LAVA } from "../data/materials";
import type { PlanetParams } from "../params";
import { clamp, smoothstep } from "../vec3";

/** Coarser than this is an orbit patch. It carries no instances. */
export const SCATTER_MAX_GRID_STEP = 28;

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
export const SCATTER_VARIANT_COUNT = 2;

/**
 * Hard cap for one chunk, every kind together. Quality presets draw a
 * prefix of this list; they do not ask the worker for a second layout.
 */
export const SCATTER_CHUNK_BUDGET = 254;

export const SCATTER_KIND_BUDGET = [42, 36, 140, 36] as const;

/** Radians. Steeper than this and that kind is not placed. */
export const SCATTER_MAX_SLOPE = [0.58, 0.78, 0.7, 1.15] as const;

const KIND_SPACING_METERS = [4.5, 3.2, 1.35, 5] as const;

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
 * Instances for one chunk. The hash is the seed, the tile, and the cell,
 * so the same chunk always places the same set. Water and over-steep cells
 * contribute nothing. Callers still drop the buffers outside the scatter
 * radius; the list itself does not depend on the camera.
 */
export function scatterFromChunk(chunk: ScatterField, params: PlanetParams): ScatterBuffers {
  const step = gridStep(chunk);
  if (!(step > 0) || step > SCATTER_MAX_GRID_STEP) return emptyScatter();
  if (!(params.vegetationDensity > 0) && !(params.rockDensity > 0)) return emptyScatter();

  const drafts: Draft[] = [];
  for (let kind = 0; kind < SCATTER_KIND_COUNT; kind += 1) {
    const density = kind === SCATTER_KIND_ROCK ? params.rockDensity : params.vegetationDensity;
    if (!(density > 0)) continue;
    const budget = SCATTER_KIND_BUDGET[kind] ?? 0;
    const spacing = (KIND_SPACING_METERS[kind] ?? 16) / Math.min(Math.max(density, 0.05), 2);
    const edge = (CHUNK_GRID_SIZE - 1) * step;
    // A chunk smaller than the spacing still runs one cell. Gate it so the
    // average over tiles stays near one instance per spacing^2, instead of
    // one per tiny chunk.
    const coverage = (edge / spacing) ** 2;
    if (coverage < 1) {
      const gate = hashUnit(
        scatterHash([
          params.seed,
          chunk.request.face + 1,
          chunk.request.lod + 3,
          chunk.request.x + 1,
          chunk.request.y + 1,
          kind + 1,
          11,
        ]),
      );
      if (gate < coverage && drafts.length < SCATTER_CHUNK_BUDGET) {
        const draft = consider(chunk, params, kind, 0, 0, CHUNK_GRID_SIZE - 1);
        if (draft) drafts.push(draft);
      }
      continue;
    }
    const stride = Math.max(1, Math.round(spacing / step));
    let placed = 0;
    for (let j = 0; j < CHUNK_GRID_SIZE - 1 && placed < budget; j += stride) {
      for (let i = 0; i < CHUNK_GRID_SIZE - 1 && placed < budget; i += stride) {
        if (drafts.length >= SCATTER_CHUNK_BUDGET) break;
        const draft = consider(chunk, params, kind, i, j, stride);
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

function consider(
  chunk: ScatterField,
  params: PlanetParams,
  kind: number,
  i: number,
  j: number,
  stride: number,
): Draft | null {
  const request = chunk.request;
  const hash = scatterHash([
    params.seed,
    request.face + 1,
    request.lod + 3,
    request.x + 1,
    request.y + 1,
    i + 1,
    j + 1,
    kind + 1,
  ]);
  const jitterU = hashUnit(hash);
  const jitterV = hashUnit(scatterHash([hash, 2]));
  const fu = Math.min(CHUNK_GRID_SIZE - 1.001, i + jitterU * stride);
  const fv = Math.min(CHUNK_GRID_SIZE - 1.001, j + jitterV * stride);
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
  const factor = placementFactor(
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
  if (!(factor > 0)) return null;
  const roll = hashUnit(scatterHash([hash, 9]));
  if (roll >= factor) return null;

  const position = bilerpVec(chunk.positions, corners, tx, ty);
  const variantRoll = hashUnit(scatterHash([hash, 4]));
  const scaleRoll = hashUnit(scatterHash([hash, 5]));
  const tint = hashUnit(scatterHash([hash, 6]));
  const color = instanceColor(kind, family, material, tint);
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
    variant: variantRoll < 0.5 ? 0 : 1,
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
    factor *= 0.35 + 0.65 * slopeT;
    factor *= 0.55 + 0.45 * smoothstep(400, 2_000, sea);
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
setWeight("ice_cap", 0, 0, 0, 0.12);
setWeight("tundra", 0.05, 0.72, 0.18, 0.62);
setWeight("boreal_forest", 0.92, 0.4, 0.28, 0.22);
setWeight("temperate_forest", 1, 0.55, 0.62, 0.12);
setWeight("grassland", 0.08, 0.28, 1, 0.1);
setWeight("savanna", 0.22, 0.4, 0.72, 0.16);
setWeight("desert", 0, 0.88, 0.04, 0.75);
setWeight("tropical_rainforest", 1, 0.6, 0.7, 0.06);
setWeight("alpine", 0.06, 0.22, 0.08, 0.9);
setWeight("wetland", 0.2, 0.55, 0.85, 0.02);
setWeight("bare_rock", 0, 0.04, 0, 1);
setWeight("beach", 0, 0.04, 0.12, 0.18);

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

function instanceColor(
  kind: number,
  family: number,
  material: number,
  tint: number,
): [number, number, number] {
  let rgb: readonly [number, number, number] = [120, 140, 90];
  if (kind === SCATTER_KIND_ROCK) {
    rgb = MATERIAL_ROCK[material] ?? MATERIAL_ROCK[0];
  } else if (family === SCATTER_FAMILY_CONIFER) rgb = [28, 72, 44];
  else if (family === SCATTER_FAMILY_BROADLEAF) rgb = [46, 118, 42];
  else if (family === SCATTER_FAMILY_SAVANNA) rgb = [112, 128, 48];
  else if (family === SCATTER_FAMILY_SCRUB) rgb = [148, 124, 64];
  else if (family === SCATTER_FAMILY_SHRUB) rgb = [64, 120, 52];
  else if (family === SCATTER_FAMILY_TUNDRA) rgb = [118, 126, 96];
  else if (family === SCATTER_FAMILY_GRASS) rgb = [150, 158, 62];
  const scale = 0.86 + tint * 0.28;
  return [
    Math.round(clamp(rgb[0] * scale, 0, 255)),
    Math.round(clamp(rgb[1] * scale, 0, 255)),
    Math.round(clamp(rgb[2] * scale, 0, 255)),
  ];
}
