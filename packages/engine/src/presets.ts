import { PLANET_PARAM_REGISTRY, clampPlanetParam, defaultPlanetParams } from "./params";
import type { PlanetParamKey, PlanetParams } from "./params";

export type PlanetPresetValues = { [K in Exclude<PlanetParamKey, "seed">]: number };

export interface PlanetPreset {
  id: string;
  label: string;
  summary: string;
  values: PlanetPresetValues;
}

function presetValues(overrides: Partial<PlanetPresetValues> = {}): PlanetPresetValues {
  const defaults = defaultPlanetParams();
  const values = {} as PlanetPresetValues;
  for (const meta of PLANET_PARAM_REGISTRY) {
    if (meta.key === "seed") continue;
    const override = overrides[meta.key];
    values[meta.key] = override === undefined ? defaults[meta.key] : override;
  }
  return values;
}

/**
 * Looks that change the plate field as well as the detail noise.
 * Seed stays with the caller so the same planet can be restyled.
 * Continents come from the plate bake, so a preset that only retunes the
 * noise leaves the coastline where it was. The airless moon turns detail
 * noise off so the crater stamps are the relief. The lava world does the
 * same so the cones and flows are the relief. Canyonlands dries the climate
 * and cuts long scars into the plateaus; count 0 on the other presets leaves
 * those worlds uncut.
 */
export const PLANET_PRESETS = [
  {
    id: "earthlike",
    label: "Earthlike",
    summary: "Continents, coastal ranges, and a shoreline near the mean height.",
    values: presetValues(),
  },
  {
    id: "highlands",
    label: "Highlands",
    summary: "Broad land and higher ranges, with little open ocean.",
    values: presetValues({
      amplitude: 7_000,
      seaLevel: -600,
      continentScale: 1.1,
      continentStrength: 0.46,
      coastBias: -0.18,
      mountainScale: 3.2,
      mountainOctaves: 6,
      mountainStrength: 0.85,
      mountainLandBias: 1,
      hillStrength: 0.12,
      detailStrength: 0.08,
      warpStrength: 0.08,
      plateCount: 8,
      continentalFraction: 0.78,
      tectonicActivity: 1.2,
      mountainHeight: 700,
      riftDepth: 250,
      boundaryWarp: 0.42,
    }),
  },
  {
    id: "archipelago",
    label: "Archipelago",
    summary: "Flooded shelves, many small plates, and short island peaks.",
    values: presetValues({
      amplitude: 2_800,
      seaLevel: 1_400,
      continentScale: 2.4,
      continentOctaves: 5,
      continentStrength: 0.62,
      coastBias: 0.28,
      mountainScale: 5,
      mountainOctaves: 4,
      mountainStrength: 0.42,
      mountainLandBias: 0.7,
      hillScale: 12,
      hillOctaves: 4,
      hillStrength: 0.28,
      detailScale: 24,
      detailOctaves: 3,
      detailStrength: 0.1,
      warpStrength: 0.45,
      warpScale: 1.8,
      plateCount: 26,
      continentalFraction: 0.15,
      mountainHeight: 400,
      riftDepth: 120,
      boundaryWarp: 0.7,
    }),
  },
  {
    id: "moon",
    label: "Airless moon",
    summary: "No air or ocean. Craters are the relief on a quiet, dry crust.",
    values: presetValues({
      amplitude: 14_000,
      seaLevel: -9_000,
      continentStrength: 0,
      mountainStrength: 0,
      hillStrength: 0,
      detailStrength: 0,
      warpStrength: 0,
      atmosphereDensity: 0,
      cloudDensity: 0,
      cloudCoverage: 0,
      plateCount: 2,
      continentalFraction: 0,
      tectonicActivity: 0,
      mountainHeight: 0,
      riftDepth: 0,
      hotspotCount: 0,
      axialTilt: 18,
      starDistance: 1.2,
      temperatureOffset: -4,
      globalMoisture: 0.04,
      craterDensity: 2.6,
      craterMinSize: 350,
      craterMaxSize: 16_000,
      craterAge: 0.45,
      craterDepthRatio: 0.17,
      craterRim: 0.22,
      volcanoDensity: 0,
      volcanicActivity: 0,
    }),
  },
  {
    id: "lava",
    label: "Lava world",
    summary: "Dry basaltic crust, subduction arcs, and hotspot chains with active flows.",
    values: presetValues({
      amplitude: 16_000,
      seaLevel: -5_200,
      continentStrength: 0,
      mountainStrength: 0,
      hillStrength: 0,
      detailStrength: 0,
      warpStrength: 0,
      plateCount: 14,
      continentalFraction: 0.08,
      tectonicActivity: 1.35,
      mountainHeight: 500,
      riftDepth: 280,
      boundaryWarp: 0.45,
      hotspotCount: 9,
      atmosphereDensity: 0.7,
      cloudDensity: 0.25,
      cloudCoverage: 0.12,
      axialTilt: 8,
      starDistance: 0.68,
      temperatureOffset: 32,
      globalMoisture: 0.08,
      windStrength: 0.6,
      volcanicActivity: 1.7,
      volcanoDensity: 1.35,
      volcanoMaxHeight: 5_200,
      calderaChance: 0.42,
      lavaFlowLength: 26_000,
    }),
  },
  {
    id: "canyons",
    label: "Canyonlands",
    summary: "Dry plateaus cut by long erosional scars and rift valleys.",
    values: presetValues({
      amplitude: 4_500,
      seaLevel: -400,
      continentStrength: 0.4,
      mountainStrength: 0.22,
      hillStrength: 0.16,
      detailStrength: 0.14,
      warpStrength: 0.2,
      plateCount: 10,
      continentalFraction: 0.72,
      tectonicActivity: 1.15,
      mountainHeight: 280,
      riftDepth: 520,
      boundaryWarp: 0.4,
      atmosphereDensity: 0.85,
      cloudDensity: 0.2,
      cloudCoverage: 0.18,
      axialTilt: 12,
      temperatureOffset: 8,
      globalMoisture: 0.2,
      windStrength: 0.85,
      craterDensity: 0,
      volcanoDensity: 0,
      canyonCount: 16,
      canyonMaxLength: 180_000,
      canyonDepth: 1_500,
      canyonWidth: 6_500,
      canyonWallSteepness: 0.78,
      canyonMeander: 0.52,
    }),
  },
] as const satisfies readonly PlanetPreset[];

export type PlanetPresetId = (typeof PLANET_PRESETS)[number]["id"];

export function planetPreset(id: string): PlanetPreset | undefined {
  return PLANET_PRESETS.find((preset) => preset.id === id);
}

export function matchingPlanetPreset(params: PlanetParams): PlanetPreset | undefined {
  return PLANET_PRESETS.find((preset) => {
    for (const key of Object.keys(preset.values) as (keyof PlanetPresetValues)[]) {
      if (params[key] !== preset.values[key]) return false;
    }
    return true;
  });
}

/** Applies every preset value except the seed, then clamps to the registry. */
export function applyPlanetPreset(current: PlanetParams, preset: PlanetPreset): PlanetParams {
  const next: PlanetParams = { ...current, ...preset.values };
  for (const meta of PLANET_PARAM_REGISTRY) {
    if (meta.key === "seed") continue;
    next[meta.key] = clampPlanetParam(meta.key, next[meta.key]);
  }
  return next;
}
