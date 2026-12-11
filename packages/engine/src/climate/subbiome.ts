import { biomeIndex } from "../data/biomes";
import { domainWarp } from "../noise/domainWarp";
import type { Vec3 } from "../noise/domainWarp";
import { fbm } from "../noise/fractal";
import type { PlanetParams } from "../params";
import { normalizeSeed } from "../prng";
import { reliefScale } from "../relief";
import { clamp, length, normalize } from "../vec3";
import type { BiomeChoice } from "./classify";

const TEMPERATE_FOREST = biomeIndex("temperate_forest");
const GRASSLAND = biomeIndex("grassland");
const BOREAL = biomeIndex("boreal_forest");
const TUNDRA = biomeIndex("tundra");
const SAVANNA = biomeIndex("savanna");
const DESERT = biomeIndex("desert");
const RAINFOREST = biomeIndex("tropical_rainforest");

/** Overrides and water. The climate bin underneath does not get a mosaic. */
const STABLE = new Set<number>([
  biomeIndex("ocean"),
  biomeIndex("ice_cap"),
  biomeIndex("alpine"),
  biomeIndex("wetland"),
  biomeIndex("bare_rock"),
  biomeIndex("beach"),
]);

/**
 * Grove and meadow wavelength on the reference planet. The fine octave of
 * the same field wiggles the edge; it does not tile a new continent.
 */
const GROVE_METERS = 2_400;
/** Scrub and dry-edge clearings, still well above a pixel at orbit. */
const POCKET_METERS = 1_100;

const GROVE_SALT = 0x51f1e2;
const POCKET_SALT = 0x165667b1;
const SEED_STRIDE = 0x45d9f3b;

/** Noise distance across which the stored id eases from parent to alternate. */
const EDGE = 0.065;

/**
 * Unit-sphere frequency for a patch of `meters` on the reference planet.
 * `radius / meters` is cycles around this planet. Dividing by `reliefScale`
 * cancels the radius, so a smaller world keeps the same angle instead of
 * stretching one patch across a continent.
 */
function angularFrequency(radius: number, meters: number): number {
  const meterFrequency = Math.max(radius, 1) / Math.max(meters, 1);
  return meterFrequency / reliefScale(radius);
}

function mixSeed(seed: number, salt: number): number {
  return (normalizeSeed(seed) + Math.imul(salt, SEED_STRIDE)) >>> 0;
}

function noiseField(params: PlanetParams, direction: Vec3, meters: number, salt: number): number {
  const frequency = angularFrequency(params.radius, meters);
  const warpSeed = mixSeed(params.seed, salt);
  const fieldSeed = mixSeed(params.seed, salt + 0x9e3779b9);
  const warped = domainWarp(warpSeed, direction.x, direction.y, direction.z, {
    amplitude: 0.72 / frequency,
    frequency: frequency * 0.46,
  });
  return fbm(fieldSeed, warped.x, warped.y, warped.z, {
    octaves: 3,
    lacunarity: 2.07,
    gain: 0.4,
    frequency,
  });
}

/**
 * `above` selects the high side of `threshold`. The band is a short blend so
 * the outline is soft without painting a kilometer of neither cover.
 */
function mixPatch(
  choice: BiomeChoice,
  alternate: number,
  field: number,
  threshold: number,
  above: boolean,
): BiomeChoice | null {
  const signed = above ? field - threshold : threshold - field;
  if (signed <= -EDGE) return null;
  const t = clamp((signed + EDGE) / (2 * EDGE), 0, 1);
  if (t <= 0 || alternate === choice.biomeId) return null;
  const parent = choice.biomeId;
  if (t >= 1) return { biomeId: alternate, secondaryBiomeId: parent, weight: 1 };
  if (t >= 0.5) return { biomeId: alternate, secondaryBiomeId: parent, weight: t };
  return { biomeId: parent, secondaryBiomeId: alternate, weight: 1 - t };
}

function mosaic(
  params: PlanetParams,
  direction: Vec3,
  choice: BiomeChoice,
  climate: { temperature: number; moisture: number },
): BiomeChoice | null {
  const parent = choice.biomeId;
  const field = noiseField(params, direction, GROVE_METERS, GROVE_SALT);

  if (parent === TEMPERATE_FOREST) return mixPatch(choice, GRASSLAND, field, 0.22, true);
  if (parent === SAVANNA) return mixPatch(choice, GRASSLAND, field, 0.16, true);
  if (parent === GRASSLAND) {
    if (climate.temperature >= 10 && climate.moisture >= 0.24) {
      return mixPatch(choice, TEMPERATE_FOREST, field, -0.3, false);
    }
    if (climate.temperature < 10 && climate.moisture >= 0.16) {
      return mixPatch(choice, BOREAL, field, -0.5, false);
    }
    return null;
  }
  if (parent === BOREAL) {
    const coldClearing = climate.temperature < 4.5;
    if (coldClearing && field > 0.48) return mixPatch(choice, TUNDRA, field, 0.52, true);
    return mixPatch(choice, GRASSLAND, field, 0.4, true);
  }
  if (parent === TUNDRA) return mixPatch(choice, BOREAL, field, -0.56, false);
  if (parent === RAINFOREST) {
    // The wet core stays closed canopy. Clearings are the dry margin only.
    if (climate.moisture >= 0.55) return null;
    const fine = noiseField(params, direction, POCKET_METERS, POCKET_SALT);
    return mixPatch(choice, GRASSLAND, fine, 0.12, true);
  }
  if (parent === DESERT) {
    const fine = noiseField(params, direction, POCKET_METERS, POCKET_SALT + 3);
    return mixPatch(choice, GRASSLAND, fine, 0.52, true);
  }
  return null;
}

/**
 * Local cover inside the parent climate class. The parent bins and the coarse
 * grids are unchanged; only the biome id written on the sample moves, and
 * only to an id that already exists.
 */
export function applySubBiome(
  params: PlanetParams,
  direction: Vec3,
  choice: BiomeChoice,
  climate: { temperature: number; moisture: number },
): BiomeChoice {
  if (STABLE.has(choice.biomeId)) return choice;
  if (!Number.isFinite(length(direction)) || length(direction) === 0) return choice;
  const unit = normalize(direction);
  return mosaic(params, unit, choice, climate) ?? choice;
}
