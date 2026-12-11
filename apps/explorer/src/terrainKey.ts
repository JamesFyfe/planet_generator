import { PLANET_PARAM_REGISTRY, isWeatherVisualParam, type PlanetParams } from "@planet/engine";

/**
 * Drawn by the renderer. They must not throw the chunk set away.
 * Density and tilt stay in the key because the climate field reads them.
 */
const VISUAL_ONLY = new Set<string>([
  "atmosphereScaleHeight",
  "atmosphereThickness",
  "rayleighR",
  "rayleighG",
  "rayleighB",
  "mieStrength",
  "cloudDensity",
  "cloudCoverage",
  "rotationPeriod",
  "scatterRadius",
  "surfaceDetail",
  "windSway",
]);

/** Chunk meshes depend on the height field and the debug channel. */
export function terrainCacheKey(channel: string, params: PlanetParams): string {
  const parts = [channel];
  for (const meta of PLANET_PARAM_REGISTRY) {
    if (VISUAL_ONLY.has(meta.key) || isWeatherVisualParam(meta.key)) continue;
    parts.push(String(params[meta.key]));
  }
  return parts.join(":");
}
