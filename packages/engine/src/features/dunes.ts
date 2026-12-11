import { biomeIndex } from "../data/biomes";
import { MATERIAL_SAND, MATERIAL_VOLCANIC } from "../data/materials";
import { climateBake, sampleClimate } from "../climate/bake";
import type { ClimatePoint } from "../climate/bake";
import { cellAtDirection } from "../climate/grid";
import { latitudeRadians } from "../climate/temperature";
import type { Vec3 } from "../noise/domainWarp";
import { fbm, ridgedMultifractal } from "../noise/fractal";
import { simplex3 } from "../noise/simplex";
import type { PlanetParams } from "../params";
import { normalizeSeed } from "../prng";
import { effectiveSeaLevel, reliefScale } from "../relief";
import { terrainHeight } from "../terrain";
import { getGlobalBake } from "../tectonics/bake";
import { add, clamp, cross, normalize, scale, smoothstep } from "../vec3";
import type { FeatureIndex, FeatureLayer, FeatureOverride, FeatureStamp } from "./layer";
import { createSphereHash } from "./sphereHash";

/** After islands, before salt flats flatten the basins dunes would otherwise roughen. */
export const DUNE_LAYER_ORDER = 500;
/**
 * Crest height at amount 1, meters. Small next to the tectonic shelf.
 * Keep this in step with the dune term in `terrainRelief`.
 */
export const DUNE_CREST_M = 48;
/** Dune coverage stays under half of the shared feature mask. Salt uses the rest. */
export const DUNE_MASK_SCALE = 0.48;

const DUNE_SALT = 0x656e7564;
const DUNE_GUST = 0x74737567;
const TRADE_LIMIT_DEG = 30;
const WESTERLY_LIMIT_DEG = 60;
const CELL_BLEND_DEG = 4.5;
/** Fully faded when the wavelength covers fewer than this many grid steps. */
const FADE_START_CELLS = 1.5;
/** Resolved once the wavelength covers this many grid steps. */
const FADE_FULL_CELLS = 6;

const Y_AXIS: Vec3 = { x: 0, y: 1, z: 0 };
const X_AXIS: Vec3 = { x: 1, y: 0, z: 0 };

const DESERT = biomeIndex("desert");
const BARE_ROCK = biomeIndex("bare_rock");
const OCEAN = biomeIndex("ocean");
const ICE = biomeIndex("ice_cap");
const TUNDRA = biomeIndex("tundra");
const BOREAL = biomeIndex("boreal_forest");
const TEMPERATE = biomeIndex("temperate_forest");
const GRASS = biomeIndex("grassland");
const SAVANNA = biomeIndex("savanna");
const RAINFOREST = biomeIndex("tropical_rainforest");
const ALPINE = biomeIndex("alpine");
const WETLAND = biomeIndex("wetland");
const BEACH = biomeIndex("beach");

const VEGETATION = new Set([
  BOREAL,
  TEMPERATE,
  GRASS,
  SAVANNA,
  RAINFOREST,
  WETLAND,
  TUNDRA,
  ALPINE,
]);

export interface DuneWeights {
  linear: number;
  crescent: number;
  star: number;
}

const EMPTY_INDEX: FeatureIndex = {
  stamps: [],
  query: () => [],
};

/**
 * Three-cell wind with a short blend at 30° and 60°.
 * The climate field switches cells in one step; a dune ridge that did the
 * same would tear. The axes are the same trades, westerlies, and polar cells.
 */
export function duneWind(direction: Vec3): Vec3 {
  const radial = normalize(direction);
  const north = {
    x: -radial.x * radial.y,
    y: 1 - radial.y * radial.y,
    z: -radial.z * radial.y,
  };
  const northLength = Math.hypot(north.x, north.y, north.z);
  if (northLength < 1e-4) return { x: 0, y: 0, z: 0 };
  const northUnit = scale(north, 1 / northLength);
  const east = cross(radial, northUnit);
  const latitude = Math.abs((latitudeRadians(radial) * 180) / Math.PI);
  const hemisphere = radial.y >= 0 ? 1 : -1;
  const { north: northComponent, east: eastComponent } = blendedCell(latitude, hemisphere);
  return {
    x: northUnit.x * northComponent + east.x * eastComponent,
    y: northUnit.y * northComponent + east.y * eastComponent,
    z: northUnit.z * northComponent + east.z * eastComponent,
  };
}

function normPair(north: number, east: number): { north: number; east: number } {
  const magnitude = Math.hypot(north, east) || 1;
  return { north: north / magnitude, east: east / magnitude };
}

function blendedCell(latitude: number, hemisphere: number): { north: number; east: number } {
  const trades = normPair(-hemisphere * 0.55, -0.83);
  const westerlies = normPair(hemisphere * 0.45, 0.89);
  const polar = normPair(-hemisphere * 0.4, -0.92);
  const toWesterlies = smoothstep(
    TRADE_LIMIT_DEG - CELL_BLEND_DEG,
    TRADE_LIMIT_DEG + CELL_BLEND_DEG,
    latitude,
  );
  const toPolar = smoothstep(
    WESTERLY_LIMIT_DEG - CELL_BLEND_DEG,
    WESTERLY_LIMIT_DEG + CELL_BLEND_DEG,
    latitude,
  );
  const midNorth = trades.north + (westerlies.north - trades.north) * toWesterlies;
  const midEast = trades.east + (westerlies.east - trades.east) * toWesterlies;
  const mixed = normPair(
    midNorth + (polar.north - midNorth) * toPolar,
    midEast + (polar.east - midEast) * toPolar,
  );
  return mixed;
}

/**
 * 0 in the horse latitudes and at the poles, higher in the core of a wind cell.
 * A low-frequency gust breaks the belts into star-dune pockets and linear belts.
 */
export function duneEnergy(params: PlanetParams, direction: Vec3): number {
  const radial = normalize(direction);
  const latitude = Math.abs((latitudeRadians(radial) * 180) / Math.PI);
  const horseBand = (latitude - TRADE_LIMIT_DEG) / 8;
  const horse = Math.exp(-(horseBand * horseBand));
  const polar = smoothstep(58, 76, latitude);
  const gust =
    0.5 +
    0.5 *
      fbm((normalizeSeed(params.seed) ^ DUNE_GUST) >>> 0, radial.x, radial.y, radial.z, {
        octaves: 2,
        frequency: 1.6,
        gain: 0.5,
      });
  const organized = (1 - polar) * (1 - 0.78 * horse);
  const strength = clamp(Number.isFinite(params.windStrength) ? params.windStrength : 0, 0, 2);
  return clamp(strength * organized * (0.35 + 0.65 * gust), 0, 2);
}

/** Star dunes where the wind is weak, crescents in between, linear ridges when it is steady. */
export function duneWeights(energy: number): DuneWeights {
  const star = 1 - smoothstep(0.28, 0.48, energy);
  const linear = smoothstep(0.62, 0.88, energy);
  const crescent = Math.max(0, 1 - star - linear);
  const sum = star + crescent + linear || 1;
  return { linear: linear / sum, crescent: crescent / sum, star: star / sum };
}

/**
 * 1 in open desert, falling off into rock and vegetation.
 * A hard biome cut would leave a scarp of sand at the first bare-rock sample.
 */
export function duneCoverage(
  climate: Pick<
    ClimatePoint,
    "biomeId" | "secondaryBiomeId" | "biomeWeight" | "moisture" | "materialId"
  >,
  seaRelative: number,
  slope: number,
): number {
  if (!(seaRelative >= 4)) return 0;
  let cover: number;
  if (climate.biomeId === DESERT) cover = climate.biomeWeight;
  else if (climate.biomeId === BARE_ROCK && climate.secondaryBiomeId === DESERT) {
    cover = (1 - climate.biomeWeight) * 0.22;
  } else if (VEGETATION.has(climate.biomeId) && climate.secondaryBiomeId === DESERT) {
    cover = (1 - climate.biomeWeight) * 0.16;
  } else if (
    climate.secondaryBiomeId === DESERT &&
    climate.biomeId !== OCEAN &&
    climate.biomeId !== ICE &&
    climate.biomeId !== BEACH
  ) {
    cover = (1 - climate.biomeWeight) * 0.45;
  } else return 0;
  const dry = 1 - smoothstep(0.16, 0.38, climate.moisture);
  const steep = smoothstep(0.18, 0.5, slope);
  const volcanic = climate.materialId === MATERIAL_VOLCANIC ? 0.8 : 0;
  const rock = Math.max(steep, volcanic);
  return clamp(cover * dry * (1 - rock), 0, 1);
}

/**
 * 0 when the wavelength is smaller than the grid can hold, 1 when it is resolved.
 * `Planet.sample` omits the grid step and stays at full detail.
 */
export function duneLod(wavelength: number, gridStepMeters: number | undefined): number {
  if (gridStepMeters === undefined || !(gridStepMeters > 0) || !(wavelength > 0)) return 1;
  const cells = wavelength / gridStepMeters;
  if (cells >= FADE_FULL_CELLS) return 1;
  if (cells <= FADE_START_CELLS) return 0;
  const t = (cells - FADE_START_CELLS) / (FADE_FULL_CELLS - FADE_START_CELLS);
  return t * t * (3 - 2 * t);
}

function wavelengthOf(params: PlanetParams): number {
  const scale = params.duneScale;
  if (!Number.isFinite(scale) || scale <= 0) return 1_600;
  return scale;
}

function baseFrequency(wavelength: number, radius: number): number {
  if (!(radius > 0) || !(wavelength > 0)) return 1;
  return (Math.PI * 2 * radius) / wavelength;
}

/**
 * Noise-space point. Travel along `wind` changes it at `freqAlong`;
 * travel across the wind changes it at `freqAcross`. One octave of this
 * stretch reads as a long ridge instead of a cell.
 */
function domainPoint(direction: Vec3, wind: Vec3, freqAlong: number, freqAcross: number): Vec3 {
  const mag = Math.hypot(wind.x, wind.y, wind.z);
  if (mag < 1e-4) return scale(direction, freqAcross);
  const wx = wind.x / mag;
  const wy = wind.y / mag;
  const wz = wind.z / mag;
  const parallel = direction.x * wx + direction.y * wy + direction.z * wz;
  const delta = freqAcross - freqAlong;
  return {
    x: direction.x * freqAcross - wx * parallel * delta,
    y: direction.y * freqAcross - wy * parallel * delta,
    z: direction.z * freqAcross - wz * parallel * delta,
  };
}

function ridgedAt(seed: number, point: Vec3): number {
  return ridgedMultifractal((seed ^ DUNE_SALT) >>> 0, point.x, point.y, point.z, {
    octaves: 1,
    frequency: 1,
  });
}

function tangentBasis(direction: Vec3): { east: Vec3; north: Vec3 } {
  const axis = Math.abs(direction.y) < 0.85 ? Y_AXIS : X_AXIS;
  const east = normalize(cross(axis, direction));
  const north = cross(direction, east);
  return { east, north };
}

function linearRidges(seed: number, direction: Vec3, wind: Vec3, freq: number): number {
  return ridgedAt(seed, domainPoint(direction, wind, freq * 0.04, freq));
}

function crescentRidges(seed: number, direction: Vec3, wind: Vec3, freq: number): number {
  const phase = simplex3(
    (seed ^ 0x51edc0de) >>> 0,
    direction.x * freq * 0.22,
    direction.y * freq * 0.22,
    direction.z * freq * 0.22,
  );
  const mag = Math.hypot(wind.x, wind.y, wind.z);
  const shift = mag > 1e-4 ? phase * (0.55 / Math.max(freq, 1)) : 0;
  const bowed = normalize(add(direction, scale(wind, shift)));
  const ridge = ridgedAt(seed ^ 0x17, domainPoint(bowed, wind, freq * 0.35, freq * 0.55));
  const gate = smoothstep(-0.15, 0.45, phase);
  return ridge * (0.3 + 0.7 * gate);
}

function starRidges(seed: number, direction: Vec3, freq: number): number {
  const { east, north } = tangentBasis(direction);
  let sum = 0;
  for (let arm = 0; arm < 3; arm++) {
    const theta = (arm / 3) * Math.PI;
    const wind = add(scale(east, Math.cos(theta)), scale(north, Math.sin(theta)));
    sum += linearRidges(seed ^ (arm * 0x9e37), direction, wind, freq * 0.82);
  }
  return sum / 3;
}

/** Ridge height in [0, 1] for one wind regime. Tests lock the linear case to the wind axis. */
export function duneShape(
  seed: number,
  direction: Vec3,
  wind: Vec3,
  energy: number,
  wavelength: number,
  radius: number,
): number {
  const radial = normalize(direction);
  const freq = baseFrequency(wavelength, radius);
  const weights = duneWeights(energy);
  let shape = 0;
  if (weights.linear > 0.001) shape += weights.linear * linearRidges(seed, radial, wind, freq);
  if (weights.crescent > 0.001)
    shape += weights.crescent * crescentRidges(seed, radial, wind, freq);
  if (weights.star > 0.001) shape += weights.star * starRidges(seed, radial, freq);
  return clamp(shape, 0, 1);
}

function slopeAt(params: PlanetParams, direction: Vec3): number {
  const bake = climateBake(params);
  return bake.slope[cellAtDirection(direction, bake.resolution)] ?? 0;
}

/**
 * Height before feature stamps. Surface overrides run with `baseHeight` 0,
 * so the sand gate has to rebuild the shelf itself.
 */
function shelfHeight(params: PlanetParams, direction: Vec3): number {
  return (
    getGlobalBake(params).sample(direction).height * reliefScale(params.radius) +
    terrainHeight(params, direction)
  );
}

function coverAt(params: PlanetParams, direction: Vec3, height: number): number {
  const seaRelative = height - effectiveSeaLevel(params);
  const climate = sampleClimate(params, direction, seaRelative);
  return duneCoverage(climate, seaRelative, slopeAt(params, direction));
}

function displacement(
  params: PlanetParams,
  direction: Vec3,
  height: number,
  gridStepMeters: number | undefined,
): { meters: number; cover: number; shape: number; lod: number } {
  const cover = coverAt(params, direction, height);
  if (!(cover > 0)) return { meters: 0, cover: 0, shape: 0, lod: 1 };
  const seed = normalizeSeed(params.seed);
  const wavelength = wavelengthOf(params);
  const wind = duneWind(direction);
  const energy = duneEnergy(params, direction);
  const shape = duneShape(seed, direction, wind, energy, wavelength, params.radius);
  const lod = duneLod(wavelength, gridStepMeters);
  const amount = clamp(params.duneAmount, 0, 2);
  return { meters: cover * amount * DUNE_CREST_M * shape * lod, cover, shape, lod };
}

export const duneLayer: FeatureLayer = {
  id: "dunes",
  order: DUNE_LAYER_ORDER,
  generate(params) {
    if (!(params.duneAmount > 0) || !(params.radius > 0)) return EMPTY_INDEX;
    const stamp: FeatureStamp = {
      id: 0,
      direction: { x: 0, y: 1, z: 0 },
      influence: Math.PI,
      age: 0,
    };
    return createSphereHash([stamp]);
  },
  applyHeight(direction, height, context, nearby) {
    if (!(context.params.duneAmount > 0) || nearby.length === 0) return height;
    return height + displacement(context.params, direction, height, context.gridStepMeters).meters;
  },
  applySurface(direction, context, nearby): FeatureOverride | undefined {
    if (!(context.params.duneAmount > 0) || nearby.length === 0) return undefined;
    const cover = coverAt(context.params, direction, shelfHeight(context.params, direction));
    if (cover < 0.28) return undefined;
    return { materialId: MATERIAL_SAND };
  },
  mask(direction, nearby, context) {
    if (!(context.params.duneAmount > 0) || nearby.length === 0) return 0;
    const field = displacement(
      context.params,
      direction,
      context.baseHeight,
      context.gridStepMeters,
    );
    if (!(field.cover > 0)) return 0;
    return field.cover * (0.22 + 0.78 * field.shape * field.lod) * DUNE_MASK_SCALE;
  },
};
