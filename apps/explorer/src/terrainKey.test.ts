import { defaultPlanetParams } from "@planet/engine";
import { describe, expect, it } from "vitest";
import { terrainCacheKey } from "./terrainKey";

describe("terrain cache key", () => {
  it("ignores atmosphere and motion parameters", () => {
    const base = terrainCacheKey("terrain", defaultPlanetParams());
    const visual = terrainCacheKey("terrain", {
      ...defaultPlanetParams(),
      rayleighB: 4,
      cloudCoverage: 0.1,
      rotationPeriod: 8,
      scatterRadius: 200,
      surfaceDetail: 0.1,
      windSway: 0,
    });
    expect(visual).toBe(base);
    const weather = terrainCacheKey("terrain", {
      ...defaultPlanetParams(),
      weatherIntensity: 0.2,
      stormFrequency: 1.4,
      weatherFrozen: 1,
      auroraStrength: 0,
    });
    expect(weather).toBe(base);
    expect(terrainCacheKey("terrain", { ...defaultPlanetParams(), atmosphereDensity: 0 })).not.toBe(
      base,
    );
    expect(terrainCacheKey("terrain", { ...defaultPlanetParams(), axialTilt: 0 })).not.toBe(base);
    expect(terrainCacheKey("terrain", { ...defaultPlanetParams(), seaLevel: 200 })).not.toBe(base);
    expect(terrainCacheKey("height", defaultPlanetParams())).not.toBe(base);
  });
});
