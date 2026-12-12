import { domainWarp } from "./noise/domainWarp";
import type { Vec3 } from "./noise/domainWarp";
import { fbm, ridgedMultifractal } from "./noise/fractal";
import { normalizeSeed } from "./prng";
import type { PlanetParams } from "./params";
import { reliefScale } from "./relief";
import { clamp, normalize, smoothstep } from "./vec3";

/**
 * Distinct from the octave stride inside fBm so a layer does not replay
 * another layer's first octave.
 */
const LAYER_STRIDE = 0x45d9f3b;

const CONTINENT_LAYER = 1;
const MOUNTAIN_LAYER = 2;
const HILL_LAYER = 3;
const DETAIL_LAYER = 4;
const WARP_LAYER = 5;

/**
 * Width of the mountain land-gate, in fBm units. The shelf used to be this
 * same smoothstep, which laid one ramp across each continent. Mountains still
 * fade in over it; the height shelves do not.
 */
const COAST_WINDOW = 0.16;

/**
 * Noise-units from one plateau tread to the next. A continent of the default
 * scale crosses one or two, so the steps read as a coast and an occasional
 * scarp rather than a staircase.
 */
const SHELF_STEP = 0.5;

/**
 * Fraction of each step whose derivative is non-zero. The rest is flat, so a
 * slow continent ramp becomes a tread plus a short scarp. The ratio does not
 * depend on how gentle the underlying noise was.
 */
const SCARP_FRACTION = 0.14;

/** Steps that fill the signed shelf. Further steps clamp, which is the outer plateau. */
const SHELF_SPAN = 2;

/**
 * Valleys are shallower than knolls of the same noise magnitude, so a plain
 * is not a bowl between every rise.
 */
const VALLEY_SCALE = 0.45;

/**
 * Detail octaves above the first would otherwise carry as much slope as the
 * broad one. A lower gain keeps the few-hundred-meter bumps in the tens of
 * meters instead of folding the plains.
 */
const DETAIL_GAIN = 0.42;

const MAX_LAYER_OCTAVES = 16;

function layerSeed(seed: number, layer: number): number {
  return (normalizeSeed(seed) + Math.imul(layer, LAYER_STRIDE)) >>> 0;
}

function layerOctaves(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_LAYER_OCTAVES, Math.max(1, Math.round(value)));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Flat shelves separated by a short rise. `relative` is the continent sample
 * measured from the coast, so `coastBias` still slides the shoreline and a
 * boundary sits on the coast.
 */
function shelve(relative: number): number {
  const scaled = relative / SHELF_STEP;
  const index = Math.floor(scaled);
  const frac = scaled - index;
  const rise = smoothstep(1 - SCARP_FRACTION, 1, frac);
  return clamp((index + rise) / SHELF_SPAN, -1, 1);
}

/**
 * Pinch fBm toward zero so most of a plateau stays near its shelf. The tails
 * become knolls and shallower valleys. The derivative is zero at the crossing,
 * which is what removes the hill-sized ramp.
 */
function knoll(raw: number): number {
  const mag = Math.abs(raw);
  if (raw >= 0) return mag * mag;
  return -Math.pow(mag, 1.35) * VALLEY_SCALE;
}

/**
 * Warp, then project back onto the sphere. Sampling the unnormalized point
 * would scale every layer's frequency by how far the warp pushed it.
 */
function fieldDirection(params: PlanetParams, unitDir: Vec3): Vec3 {
  if (params.warpStrength <= 0) return unitDir;
  const shifted = domainWarp(layerSeed(params.seed, WARP_LAYER), unitDir.x, unitDir.y, unitDir.z, {
    amplitude: params.warpStrength,
    frequency: params.warpScale,
  });
  return normalize(shifted);
}

/**
 * Layered height in meters, before the sea-level offset.
 * Continents are flat shelves with a short scarp between them, mountains are
 * ridged and fade in inland, hills are knolls and shallow valleys on those
 * shelves, and detail is mid-frequency roughness of tens of meters. Strengths
 * are weights: dividing by their sum keeps the result inside
 * [-amplitude, amplitude], which is what skirts and the camera far plane assume.
 * Frequencies stay on the unit sphere. `reliefScale` changes the meter
 * amplitude, not the angular shape, so a smaller planet is the same landform.
 */
export function terrainHeight(params: PlanetParams, unitDir: Vec3): number {
  const continentWeight = params.continentStrength;
  const mountainWeight = params.mountainStrength;
  const hillWeight = params.hillStrength;
  const detailWeight = params.detailStrength;
  const span = continentWeight + mountainWeight + hillWeight + detailWeight;
  if (params.amplitude === 0 || span === 0) return 0;

  const position = fieldDirection(params, unitDir);
  const needsMask =
    continentWeight !== 0 ||
    hillWeight !== 0 ||
    (mountainWeight !== 0 && params.mountainLandBias !== 0);

  let mask = 1;
  let continent = 0;
  if (needsMask) {
    continent = fbm(layerSeed(params.seed, CONTINENT_LAYER), position.x, position.y, position.z, {
      octaves: layerOctaves(params.continentOctaves),
      frequency: params.continentScale,
    });
    // Higher coast bias demands a higher continent sample before the shelf
    // rises, so the same noise field has more ocean.
    mask = smoothstep(params.coastBias - COAST_WINDOW, params.coastBias + COAST_WINDOW, continent);
  }

  const shelf = continentWeight !== 0 ? shelve(continent - params.coastBias) : 0;
  let mountain = 0;
  if (mountainWeight !== 0) {
    const ridge = ridgedMultifractal(
      layerSeed(params.seed, MOUNTAIN_LAYER),
      position.x,
      position.y,
      position.z,
      {
        octaves: layerOctaves(params.mountainOctaves),
        frequency: params.mountainScale,
      },
    );
    const inland = smoothstep(0.42, 0.72, mask);
    const gate = lerp(1 - params.mountainLandBias, 1, inland);
    mountain = ridge * gate;
  }

  let hill = 0;
  if (hillWeight !== 0) {
    const hills = fbm(layerSeed(params.seed, HILL_LAYER), position.x, position.y, position.z, {
      octaves: layerOctaves(params.hillOctaves),
      frequency: params.hillScale,
    });
    // The lobe curve keeps a highland off a single slope. The mask only
    // fades those knolls toward the basin.
    hill = knoll(hills) * lerp(0.3, 1, mask);
  }

  let detail = 0;
  if (detailWeight !== 0) {
    detail = fbm(layerSeed(params.seed, DETAIL_LAYER), position.x, position.y, position.z, {
      octaves: layerOctaves(params.detailOctaves),
      frequency: params.detailScale,
      gain: DETAIL_GAIN,
    });
  }

  const shaped =
    shelf * continentWeight + mountain * mountainWeight + hill * hillWeight + detail * detailWeight;
  return clamp(shaped / span, -1, 1) * params.amplitude * reliefScale(params.radius);
}

/**
 * Characteristic noise frequency for skirt depth. Detail is down-weighted:
 * its meter contribution is small, and using its raw scale always hit the
 * skirt cap and pulled a thick apron down every coarse edge.
 */
export function terrainSkirtFrequency(params: PlanetParams): number {
  const terms: readonly [number, number][] = [
    [params.continentScale, params.continentStrength],
    [params.mountainScale, params.mountainStrength],
    [params.hillScale, params.hillStrength],
    [params.detailScale, params.detailStrength * 0.25],
  ];
  let weighted = 0;
  let weight = 0;
  for (const [frequency, strength] of terms) {
    if (strength <= 0) continue;
    weighted += frequency * strength;
    weight += strength;
  }
  if (weight <= 0) return 1;
  return Math.max(1, weighted / weight);
}
