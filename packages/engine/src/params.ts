export const PLANET_PARAMS_VERSION = 12;

export interface ParamMeta {
  key: string;
  label: string;
  min: number;
  max: number;
  default: number;
  step: number;
  group: string;
}

/**
 * Slider metadata is the only source for planet parameters. The explorer
 * builds its panel from this list; do not add a parallel set of controls.
 * Radius, relief, and sea level are meters. 50 km is the default radius.
 * The slider is 5 km–50 km for now, so relief can be tuned at these sizes.
 * Shelf, basin, relief, and sea level are meters at 50 km and scale with
 * radius. Octave counts stay under the fBm cap of 16.
 *
 * Version 3 replaces the single noise layer (`noiseScale`, `octaves`) with
 * one scale, octave count, and strength per terrain layer.
 * Version 4 adds atmosphere, cloud, and motion fields. Rayleigh and Mie values
 * are coefficients in 1e-6 per meter. Density scales them in the renderer.
 * Zero density is an airless body.
 * Version 5 adds the tectonic bake. Continents and boundary belts come from
 * that bake; the layered noise stays as detail on top of the shelf.
 * Version 6 adds climate. Density and axial tilt are shared with the
 * atmosphere: they change both the sky and the biome field.
 * Version 7 adds craters. Size is the rim-to-rim diameter in meters.
 * Depth / diameter and rim height are ratios. Age bias below 1 seeds more
 * ancient, shallow craters. Density 0 leaves the height field unchanged.
 * Version 8 adds volcanoes. Density 0 leaves the height field unchanged.
 * Hotspot chains use the existing tectonic hotspot count, so the hotspot
 * field and the chains stay one list. Heights are meters.
 * Version 9 adds canyons. Count 0 leaves the height field unchanged.
 * Length, depth, and width are meters. The floor of a cut is sea level.
 * Version 10 adds dunes, salt flats, and island shelves. Amount, frequency,
 * shelf width, and archipelago density at 0 leave the height field unchanged.
 * Dune scale and shelf width are meters.
 * Version 11 adds hydrology. River density 0 removes the network.
 * Version 12 adds surface scatter and weather. Scatter densities scale how
 * many instances a chunk places. The same world cell keeps its plant when a
 * chunk splits. Scatter radius is meters. Detail
 * strength and wind sway are shader uniforms and do not move a vertex.
 * Weather intensity, storm frequency, aurora, and the magnetic field do
 * not change the climate bake. Cloud coverage and wind stay the existing
 * cloud and climate sliders.
 */
export const PLANET_PARAM_REGISTRY = [
  {
    key: "seed",
    label: "Seed",
    min: 0,
    max: 1_000_000,
    step: 1,
    default: 1,
    group: "World",
  },
  {
    key: "radius",
    label: "Radius (m)",
    min: 5_000,
    max: 50_000,
    step: 1_000,
    default: 50_000,
    group: "World",
  },
  {
    key: "continentScale",
    label: "Scale",
    min: 0.4,
    max: 6,
    step: 0.1,
    default: 1.4,
    group: "Continents",
  },
  {
    key: "continentOctaves",
    label: "Octaves",
    min: 1,
    max: 6,
    step: 1,
    default: 2,
    group: "Continents",
  },
  {
    key: "continentStrength",
    label: "Strength",
    min: 0,
    max: 1,
    step: 0.01,
    default: 0.55,
    group: "Continents",
  },
  {
    key: "coastBias",
    label: "Coast bias",
    min: -0.5,
    max: 0.5,
    step: 0.01,
    default: 0.08,
    group: "Continents",
  },
  {
    key: "mountainScale",
    label: "Scale",
    min: 1,
    max: 12,
    step: 0.1,
    default: 3.5,
    group: "Mountains",
  },
  {
    key: "mountainOctaves",
    label: "Octaves",
    min: 1,
    max: 8,
    step: 1,
    default: 5,
    group: "Mountains",
  },
  {
    key: "mountainStrength",
    label: "Strength",
    min: 0,
    max: 1,
    step: 0.01,
    default: 0.4,
    group: "Mountains",
  },
  {
    key: "mountainLandBias",
    label: "Land bias",
    min: 0,
    max: 1,
    step: 0.01,
    default: 0.9,
    group: "Mountains",
  },
  {
    key: "hillScale",
    label: "Scale",
    min: 2,
    max: 20,
    step: 0.1,
    default: 12,
    group: "Hills",
  },
  {
    key: "hillOctaves",
    label: "Octaves",
    min: 1,
    max: 6,
    step: 1,
    default: 3,
    group: "Hills",
  },
  {
    key: "hillStrength",
    label: "Strength",
    min: 0,
    max: 1,
    step: 0.01,
    default: 0.16,
    group: "Hills",
  },
  {
    key: "detailScale",
    label: "Scale",
    min: 6,
    max: 80,
    step: 0.5,
    default: 36,
    group: "Detail",
  },
  {
    key: "detailOctaves",
    label: "Octaves",
    min: 1,
    max: 4,
    step: 1,
    default: 3,
    group: "Detail",
  },
  {
    key: "detailStrength",
    label: "Strength",
    min: 0,
    max: 1,
    step: 0.01,
    default: 0.04,
    group: "Detail",
  },
  {
    key: "warpStrength",
    label: "Strength",
    min: 0,
    max: 0.75,
    step: 0.01,
    default: 0.18,
    group: "Warp",
  },
  {
    key: "warpScale",
    label: "Scale",
    min: 0.4,
    max: 6,
    step: 0.1,
    default: 1.1,
    group: "Warp",
  },
  {
    key: "amplitude",
    label: "Relief (m)",
    min: 0,
    max: 20_000,
    step: 100,
    default: 1_200,
    group: "Surface",
  },
  {
    key: "seaLevel",
    label: "Sea level (m)",
    min: -10_000,
    max: 10_000,
    step: 100,
    default: 0,
    group: "Surface",
  },
  {
    key: "atmosphereDensity",
    label: "Density",
    min: 0,
    max: 4,
    default: 1,
    step: 0.05,
    group: "Atmosphere",
  },
  {
    key: "atmosphereScaleHeight",
    label: "Scale height (m)",
    min: 100,
    max: 30_000,
    default: 2_000,
    step: 50,
    group: "Atmosphere",
  },
  {
    key: "atmosphereThickness",
    label: "Thickness (m)",
    min: 0,
    max: 80_000,
    default: 8_000,
    step: 100,
    group: "Atmosphere",
  },
  {
    key: "rayleighR",
    label: "Rayleigh R",
    min: 0,
    max: 800,
    default: 50,
    step: 1,
    group: "Atmosphere",
  },
  {
    key: "rayleighG",
    label: "Rayleigh G",
    min: 0,
    max: 800,
    default: 110,
    step: 1,
    group: "Atmosphere",
  },
  {
    key: "rayleighB",
    label: "Rayleigh B",
    min: 0,
    max: 1_200,
    default: 225,
    step: 1,
    group: "Atmosphere",
  },
  {
    key: "mieStrength",
    label: "Mie strength",
    min: 0,
    max: 200,
    default: 20,
    step: 1,
    group: "Atmosphere",
  },
  {
    key: "cloudDensity",
    label: "Cloud density",
    min: 0,
    max: 1,
    default: 0.65,
    step: 0.01,
    group: "Clouds",
  },
  {
    key: "cloudCoverage",
    label: "Coverage",
    min: 0,
    max: 1,
    default: 0.48,
    step: 0.01,
    group: "Clouds",
  },
  {
    key: "axialTilt",
    label: "Axial tilt (°)",
    min: -90,
    max: 90,
    default: 23.4,
    step: 0.1,
    group: "Motion",
  },
  {
    key: "rotationPeriod",
    label: "Rotation (h)",
    min: 0.5,
    max: 240,
    default: 24,
    step: 0.5,
    group: "Motion",
  },
  {
    key: "plateCount",
    label: "Plate count",
    min: 2,
    max: 40,
    default: 12,
    step: 1,
    group: "Tectonics",
  },
  {
    key: "continentalFraction",
    label: "Continental fraction",
    min: 0,
    max: 1,
    default: 0.35,
    step: 0.01,
    group: "Tectonics",
  },
  {
    key: "tectonicActivity",
    label: "Tectonic activity",
    min: 0,
    max: 2,
    default: 1,
    step: 0.05,
    group: "Tectonics",
  },
  {
    key: "mountainHeight",
    label: "Mountain height (m)",
    min: 0,
    max: 12_000,
    default: 1_400,
    step: 100,
    group: "Tectonics",
  },
  {
    key: "riftDepth",
    label: "Rift depth (m)",
    min: 0,
    max: 8_000,
    default: 200,
    step: 100,
    group: "Tectonics",
  },
  {
    key: "boundaryWarp",
    label: "Boundary warp",
    min: 0,
    max: 0.75,
    default: 0.5,
    step: 0.01,
    group: "Tectonics",
  },
  {
    key: "hotspotCount",
    label: "Hotspot count",
    min: 0,
    max: 24,
    default: 5,
    step: 1,
    group: "Tectonics",
  },
  {
    key: "starDistance",
    label: "Star distance",
    min: 0.4,
    max: 2.5,
    default: 1,
    step: 0.01,
    group: "Climate",
  },
  {
    key: "temperatureOffset",
    label: "Temperature offset (°C)",
    min: -40,
    max: 40,
    default: 0,
    step: 1,
    group: "Climate",
  },
  {
    key: "globalMoisture",
    label: "Moisture",
    min: 0,
    max: 2,
    default: 1,
    step: 0.01,
    group: "Climate",
  },
  {
    key: "windStrength",
    label: "Wind",
    min: 0,
    max: 2,
    default: 1,
    step: 0.01,
    group: "Climate",
  },
  {
    key: "biomeSharpness",
    label: "Biome sharpness",
    min: 0.25,
    max: 8,
    default: 2,
    step: 0.05,
    group: "Climate",
  },
  {
    key: "craterDensity",
    label: "Density",
    min: 0,
    max: 4,
    default: 0,
    step: 0.01,
    group: "Craters",
  },
  {
    key: "craterMinSize",
    label: "Minimum size (m)",
    min: 50,
    max: 20_000,
    default: 400,
    step: 10,
    group: "Craters",
  },
  {
    key: "craterMaxSize",
    label: "Maximum size (m)",
    min: 200,
    max: 200_000,
    default: 12_000,
    step: 100,
    group: "Craters",
  },
  {
    key: "craterAge",
    label: "Age bias",
    min: 0.25,
    max: 4,
    default: 1,
    step: 0.05,
    group: "Craters",
  },
  {
    key: "craterDepthRatio",
    label: "Depth / diameter",
    min: 0.02,
    max: 0.4,
    default: 0.16,
    step: 0.01,
    group: "Craters",
  },
  {
    key: "craterRim",
    label: "Rim height",
    min: 0,
    max: 1,
    default: 0.2,
    step: 0.01,
    group: "Craters",
  },
  {
    key: "volcanicActivity",
    label: "Activity",
    min: 0,
    max: 2,
    default: 1,
    step: 0.05,
    group: "Volcanoes",
  },
  {
    key: "volcanoDensity",
    label: "Density",
    min: 0,
    max: 4,
    default: 0,
    step: 0.01,
    group: "Volcanoes",
  },
  {
    key: "volcanoMaxHeight",
    label: "Maximum height (m)",
    min: 100,
    max: 12_000,
    default: 4_500,
    step: 100,
    group: "Volcanoes",
  },
  {
    key: "calderaChance",
    label: "Caldera chance",
    min: 0,
    max: 1,
    default: 0.3,
    step: 0.01,
    group: "Volcanoes",
  },
  {
    key: "lavaFlowLength",
    label: "Lava flow length (m)",
    min: 0,
    max: 80_000,
    default: 14_000,
    step: 500,
    group: "Volcanoes",
  },
  {
    key: "canyonCount",
    label: "Count",
    min: 0,
    max: 40,
    default: 0,
    step: 1,
    group: "Canyons",
  },
  {
    key: "canyonMaxLength",
    label: "Maximum length (m)",
    min: 8_000,
    max: 500_000,
    default: 140_000,
    step: 1_000,
    group: "Canyons",
  },
  {
    key: "canyonDepth",
    label: "Depth (m)",
    min: 50,
    max: 6_000,
    default: 800,
    step: 10,
    group: "Canyons",
  },
  {
    key: "canyonWidth",
    label: "Width (m)",
    min: 400,
    max: 30_000,
    default: 4_800,
    step: 100,
    group: "Canyons",
  },
  {
    key: "canyonWallSteepness",
    label: "Wall steepness",
    min: 0,
    max: 1,
    default: 0.7,
    step: 0.01,
    group: "Canyons",
  },
  {
    key: "canyonMeander",
    label: "Meander",
    min: 0,
    max: 1,
    default: 0.4,
    step: 0.01,
    group: "Canyons",
  },
  {
    key: "duneAmount",
    label: "Amount",
    min: 0,
    max: 2,
    default: 0,
    step: 0.01,
    group: "Dunes",
  },
  {
    key: "duneScale",
    label: "Scale (m)",
    min: 250,
    max: 12_000,
    default: 1_600,
    step: 50,
    group: "Dunes",
  },
  {
    key: "saltFlatFrequency",
    label: "Frequency",
    min: 0,
    max: 1,
    default: 0,
    step: 0.01,
    group: "Salt flats",
  },
  {
    key: "shelfWidth",
    label: "Shelf width (m)",
    min: 0,
    max: 80_000,
    default: 0,
    step: 500,
    group: "Islands",
  },
  {
    key: "archipelagoDensity",
    label: "Archipelago density",
    min: 0,
    max: 4,
    default: 0,
    step: 0.01,
    group: "Islands",
  },
  {
    key: "riverDensity",
    label: "River density",
    min: 0,
    max: 1,
    default: 0.55,
    step: 0.01,
    group: "Hydrology",
  },
  {
    key: "rainfallScale",
    label: "Rainfall scale",
    min: 0,
    max: 4,
    default: 1,
    step: 0.05,
    group: "Hydrology",
  },
  {
    key: "lakeSizeThreshold",
    label: "Lake size (m²)",
    min: 0,
    max: 400_000_000,
    default: 12_000_000,
    step: 1_000_000,
    group: "Hydrology",
  },
  {
    key: "carvingStrength",
    label: "Carving (m)",
    min: 0,
    max: 2_000,
    default: 220,
    step: 10,
    group: "Hydrology",
  },
  {
    key: "glacierExtent",
    label: "Glacier extent",
    min: 0,
    max: 2,
    default: 1,
    step: 0.05,
    group: "Hydrology",
  },
  {
    key: "vegetationDensity",
    label: "Vegetation density",
    min: 0,
    max: 2,
    default: 1,
    step: 0.01,
    group: "Scatter",
  },
  {
    key: "scatterRadius",
    label: "Scatter radius (m)",
    min: 80,
    max: 4_000,
    default: 1_600,
    step: 20,
    group: "Scatter",
  },
  {
    key: "rockDensity",
    label: "Rock density",
    min: 0,
    max: 2,
    default: 1.15,
    step: 0.01,
    group: "Scatter",
  },
  {
    key: "surfaceDetail",
    label: "Detail strength",
    min: 0,
    max: 1,
    default: 0.75,
    step: 0.01,
    group: "Scatter",
  },
  {
    key: "windSway",
    label: "Wind sway",
    min: 0,
    max: 2,
    default: 0.85,
    step: 0.01,
    group: "Scatter",
  },
  {
    key: "weatherIntensity",
    label: "Intensity",
    min: 0,
    max: 2,
    default: 1,
    step: 0.01,
    group: "Weather",
  },
  {
    key: "stormFrequency",
    label: "Storm frequency",
    min: 0,
    max: 2,
    default: 0.65,
    step: 0.01,
    group: "Weather",
  },
  {
    key: "auroraStrength",
    label: "Aurora",
    min: 0,
    max: 2,
    default: 0.8,
    step: 0.01,
    group: "Weather",
  },
  {
    key: "magneticField",
    label: "Magnetic field",
    min: 0,
    max: 2,
    default: 1,
    step: 0.01,
    group: "Weather",
  },
  {
    key: "weatherFrozen",
    label: "Freeze",
    min: 0,
    max: 1,
    default: 0,
    step: 1,
    group: "Weather",
  },
] as const satisfies readonly ParamMeta[];

export type PlanetParamKey = (typeof PLANET_PARAM_REGISTRY)[number]["key"];

export type PlanetParams = { version: typeof PLANET_PARAMS_VERSION } & {
  [K in PlanetParamKey]: number;
};

const META_BY_KEY = new Map<PlanetParamKey, ParamMeta>(
  PLANET_PARAM_REGISTRY.map((param) => [param.key, param]),
);

export function isPlanetParamKey(key: string): key is PlanetParamKey {
  return META_BY_KEY.has(key as PlanetParamKey);
}

export function paramMeta(key: PlanetParamKey): ParamMeta {
  const meta = META_BY_KEY.get(key);
  if (!meta) {
    throw new Error(`Unknown planet parameter "${key}"`);
  }
  return meta;
}

export function defaultPlanetParams(): PlanetParams {
  const values = {} as { [K in PlanetParamKey]: number };
  for (const param of PLANET_PARAM_REGISTRY) {
    values[param.key] = param.default;
  }
  return { version: PLANET_PARAMS_VERSION, ...values };
}

/**
 * Sliders that do not change height, climate, or chunk colors.
 * The climate cache and the chunk cache both skip them.
 */
export const WEATHER_VISUAL_PARAMS: readonly PlanetParamKey[] = [
  "weatherIntensity",
  "stormFrequency",
  "auroraStrength",
  "magneticField",
  "weatherFrozen",
];

const WEATHER_VISUAL = new Set<string>(WEATHER_VISUAL_PARAMS);

export function isWeatherVisualParam(key: string): boolean {
  return WEATHER_VISUAL.has(key);
}

export function clampPlanetParam(key: PlanetParamKey, value: number): number {
  const meta = paramMeta(key);
  if (!Number.isFinite(value)) return meta.default;
  return Math.min(meta.max, Math.max(meta.min, value));
}
