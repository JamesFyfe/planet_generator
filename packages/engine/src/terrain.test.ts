import { describe, expect, it } from "vitest";
import {
  PLANET_PARAM_REGISTRY,
  PLANET_PRESETS,
  applyPlanetPreset,
  createPlanet,
  defaultPlanetParams,
  fbm,
  matchingPlanetPreset,
  terrainRelief,
  type PlanetParams,
} from "./index";
import type { Vec3 } from "./noise/domainWarp";
import { terrainHeight } from "./terrain";
import { cross, normalize } from "./vec3";

const DIRECTIONS: Vec3[] = [
  { x: 1, y: 0, z: 0 },
  { x: 0.2, y: -0.4, z: 0.5 },
  { x: -0.3, y: 0.8, z: -0.2 },
  { x: 0, y: 1, z: 0 },
  { x: 0.4, y: 0.2, z: 0.9 },
];

function heights(params: PlanetParams): number[] {
  const planet = createPlanet(params);
  return DIRECTIONS.map((dir) => planet.sample(dir).height);
}

function fibonacci(count: number): Vec3[] {
  const golden = Math.PI * (3 - Math.sqrt(5));
  const dirs: Vec3[] = [];
  for (let i = 0; i < count; i++) {
    const y = 1 - (2 * i) / (count - 1);
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    dirs.push({ x: Math.cos(theta) * ring, y, z: Math.sin(theta) * ring });
  }
  return dirs;
}

function tangentFrame(dir: Vec3): { east: Vec3; north: Vec3 } {
  const axis = Math.abs(dir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const east = normalize(cross(axis, dir));
  const north = normalize(cross(dir, east));
  return { east, north };
}

/** Step `meters` along a unit tangent. Radius is only the conversion to angle. */
function step(dir: Vec3, tangent: Vec3, meters: number, radius: number): Vec3 {
  const angle = meters / radius;
  return normalize({
    x: dir.x + tangent.x * angle,
    y: dir.y + tangent.y * angle,
    z: dir.z + tangent.z * angle,
  });
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[index] ?? 0;
}

describe("layered terrain", () => {
  it("returns the same height for the same params and direction", () => {
    const params = defaultPlanetParams();
    const dir = { x: 0.2, y: -0.4, z: 0.5 };
    const first = terrainHeight(params, dir);
    terrainHeight({ ...params, seed: 99 }, dir);
    expect(terrainHeight(params, dir)).toBe(first);
    expect(terrainHeight({ ...params }, dir)).toBe(first);
    expect(Number.isFinite(first)).toBe(true);
  });

  it("is deterministic for the same seed and params", () => {
    const params = defaultPlanetParams();
    const first = heights(params);
    heights({ ...params, seed: 99 });
    expect(heights(params)).toEqual(first);
    expect(first.every((height) => Number.isFinite(height))).toBe(true);
  });

  it("keeps the same angular shape when the radius changes", () => {
    const dir = { x: 0.2, y: 0.5, z: 0.3 };
    const large = terrainHeight(defaultPlanetParams(), dir);
    const small = terrainHeight({ ...defaultPlanetParams(), radius: 10_000 }, dir);
    expect(small).toBeCloseTo(large * (10_000 / 50_000), 6);
  });

  it("holds inland shelves flatter than a low-frequency fBm, with small roughness", () => {
    // Mountains stay ridged. This is the shelf, the knolls, and the detail,
    // which used to be one ramp. The control is an fBm at the old hill
    // frequency, scaled to the same height spread.
    const params = { ...defaultPlanetParams(), mountainStrength: 0, seed: 1 };
    const radius = params.radius;
    const dirs = fibonacci(192);
    const sampled = dirs.map((dir) => terrainHeight(params, dir));
    const mean = sampled.reduce((sum, height) => sum + height, 0) / sampled.length;
    const std = Math.sqrt(
      sampled.reduce((sum, height) => sum + (height - mean) ** 2, 0) / sampled.length,
    );
    const grade = (sample: (dir: Vec3) => number, dir: Vec3, meters: number) => {
      const { east, north } = tangentFrame(dir);
      const here = sample(dir);
      return Math.atan(
        Math.hypot(
          sample(step(dir, east, meters, radius)) - here,
          sample(step(dir, north, meters, radius)) - here,
        ) / meters,
      );
    };
    const shelfParams = { ...params, hillStrength: 0, detailStrength: 0 };
    const shelfHeight = (dir: Vec3) => terrainHeight(shelfParams, dir);
    // High tread: the shelf is locally flat and not the basin. Scarps fail
    // the grade test, so this is inland plateau rather than the coast.
    const inland = dirs.filter(
      (dir) => shelfHeight(dir) > -80 && grade(shelfHeight, dir, 2_000) < 0.004,
    );

    const local = 1_500;
    const terrainSlope = inland.map((dir) => grade((at) => terrainHeight(params, at), dir, local));
    const rampSlope = inland.map((dir) =>
      grade((at) => fbm(1, at.x, at.y, at.z, { octaves: 3, frequency: 8 }) * std, dir, local),
    );
    const fraction = (values: number[], cut: number) =>
      values.filter((slope) => slope < cut).length / values.length;
    const variance = (values: number[]) => {
      const avg = values.reduce((sum, value) => sum + value, 0) / values.length;
      return values.reduce((sum, value) => sum + (value - avg) ** 2, 0) / values.length;
    };
    const flatCut = 0.03;
    const terrainFlat = fraction(terrainSlope, flatCut);
    const rampFlat = fraction(rampSlope, flatCut);
    const rough = inland.map((dir) => {
      const { east } = tangentFrame(dir);
      const here = terrainHeight(params, dir);
      return Math.abs(terrainHeight(params, step(dir, east, 700, radius)) - here);
    });
    const roughMedian = percentile(rough, 0.5);
    // About 1.7°. The low-frequency fBm is past this almost everywhere;
    // plateau samples should clear it, with a margin so a small retune
    // does not flip the test.
    expect(inland.length).toBeGreaterThan(20);
    expect(terrainFlat).toBeGreaterThan(0.35);
    expect(rampFlat).toBeLessThan(0.25);
    expect(terrainFlat).toBeGreaterThan(rampFlat + 0.2);
    expect(variance(terrainSlope)).toBeLessThan(variance(rampSlope));
    // Neighbors a few hundred meters apart still move, by tens of meters
    // rather than another shelf.
    expect(roughMedian).toBeGreaterThan(8);
    expect(roughMedian).toBeLessThan(32);
  });

  it("changes when any layer weight, scale, or the warp changes", () => {
    const base = heights(defaultPlanetParams());
    const patches: Partial<PlanetParams>[] = [
      { continentStrength: 0 },
      { mountainStrength: 0 },
      { hillStrength: 0 },
      { detailStrength: 0 },
      { warpStrength: 0 },
      { continentScale: 4 },
      { mountainScale: 8 },
      { hillScale: 16 },
      { detailScale: 32 },
      { coastBias: -0.4 },
      { mountainLandBias: 0 },
    ];
    for (const patch of patches) {
      expect(heights({ ...defaultPlanetParams(), ...patch })).not.toEqual(base);
    }
  });

  it("stays inside the relief and drops the detail when every layer is off", () => {
    const params = defaultPlanetParams();
    const limit = terrainRelief(params) + 1;
    for (const height of heights(params)) {
      expect(height).toBeGreaterThanOrEqual(-limit);
      expect(height).toBeLessThanOrEqual(limit);
    }
    const silent = heights({
      ...params,
      continentStrength: 0,
      mountainStrength: 0,
      hillStrength: 0,
      detailStrength: 0,
    });
    expect(silent).toEqual(heights({ ...params, amplitude: 0 }));
  });

  it("keeps both ocean and land at the default settings", () => {
    const planet = createPlanet(defaultPlanetParams());
    const count = 96;
    const golden = Math.PI * (3 - Math.sqrt(5));
    let land = 0;
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < count; i++) {
      const y = 1 - (2 * i) / (count - 1);
      const ring = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = golden * i;
      const sample = planet.sample({
        x: Math.cos(theta) * ring,
        y,
        z: Math.sin(theta) * ring,
      });
      if (sample.seaRelativeHeight >= 0) land += 1;
      min = Math.min(min, sample.height);
      max = Math.max(max, sample.height);
    }
    const fraction = land / count;
    expect(fraction).toBeGreaterThan(0.2);
    expect(fraction).toBeLessThan(0.7);
    expect(max - min).toBeGreaterThan(500);
  });
});

describe("presets", () => {
  it("offers looks whose values stay inside the registry", () => {
    expect(PLANET_PRESETS.map((preset) => preset.id)).toEqual([
      "earthlike",
      "highlands",
      "archipelago",
      "moon",
      "lava",
      "canyons",
      "dunes",
    ]);
    for (const preset of PLANET_PRESETS) {
      expect(preset.label.length).toBeGreaterThan(0);
      for (const meta of PLANET_PARAM_REGISTRY) {
        if (meta.key === "seed") continue;
        const value = preset.values[meta.key];
        expect(value).toBeGreaterThanOrEqual(meta.min);
        expect(value).toBeLessThanOrEqual(meta.max);
      }
    }
  });

  it("keeps the seed and matches earthlike at the defaults", () => {
    const current = { ...defaultPlanetParams(), seed: 42, mountainStrength: 1 };
    const earth = PLANET_PRESETS[0];
    const highlands = PLANET_PRESETS[1];
    const islands = PLANET_PRESETS[2];
    if (!earth || !highlands || !islands) throw new Error("missing preset");
    const applied = applyPlanetPreset(current, earth);
    expect(applied.seed).toBe(42);
    expect(matchingPlanetPreset(applied)?.id).toBe("earthlike");
    expect(matchingPlanetPreset(defaultPlanetParams())?.id).toBe("earthlike");
    const rugged = applyPlanetPreset(current, highlands);
    const scattered = applyPlanetPreset(current, islands);
    expect(heights(rugged)).not.toEqual(heights(applied));
    expect(heights(scattered)).not.toEqual(heights(rugged));
    expect(matchingPlanetPreset(rugged)?.id).toBe("highlands");
    expect(rugged.continentalFraction).toBeGreaterThan(applied.continentalFraction);
    expect(rugged.mountainHeight).toBeGreaterThan(applied.mountainHeight);
    expect(scattered.seaLevel).toBeGreaterThan(applied.seaLevel);
    expect(scattered.continentalFraction).toBeLessThan(applied.continentalFraction);
    expect(scattered.plateCount).toBeGreaterThan(applied.plateCount);
    const moon = PLANET_PRESETS.find((preset) => preset.id === "moon");
    if (!moon) throw new Error("missing moon preset");
    const airless = applyPlanetPreset(current, moon);
    expect(matchingPlanetPreset(airless)?.id).toBe("moon");
    expect(airless.atmosphereDensity).toBe(0);
    expect(airless.craterDensity).toBeGreaterThan(1);
    expect(airless.volcanoDensity).toBe(0);
    expect(airless.seed).toBe(42);
    const lava = PLANET_PRESETS.find((preset) => preset.id === "lava");
    if (!lava) throw new Error("missing lava preset");
    const molten = applyPlanetPreset(current, lava);
    expect(matchingPlanetPreset(molten)?.id).toBe("lava");
    expect(molten.volcanoDensity).toBeGreaterThan(1);
    expect(molten.volcanicActivity).toBeGreaterThan(1);
    expect(molten.hotspotCount).toBeGreaterThan(applied.hotspotCount);
    expect(molten.lavaFlowLength).toBeGreaterThan(10_000);
    expect(molten.continentStrength).toBe(0);
    const canyons = PLANET_PRESETS.find((preset) => preset.id === "canyons");
    if (!canyons) throw new Error("missing canyon preset");
    const carved = applyPlanetPreset(current, canyons);
    expect(matchingPlanetPreset(carved)?.id).toBe("canyons");
    expect(carved.canyonCount).toBeGreaterThan(8);
    expect(carved.canyonDepth).toBeGreaterThan(1_000);
    expect(carved.globalMoisture).toBeLessThan(applied.globalMoisture);
    expect(carved.volcanoDensity).toBe(0);
    expect(carved.craterDensity).toBe(0);
    const dunes = PLANET_PRESETS.find((preset) => preset.id === "dunes");
    if (!dunes) throw new Error("missing dune preset");
    const dry = applyPlanetPreset(current, dunes);
    expect(matchingPlanetPreset(dry)?.id).toBe("dunes");
    expect(dry.duneAmount).toBeGreaterThan(0);
    expect(dry.saltFlatFrequency).toBeGreaterThan(0);
    expect(dry.shelfWidth).toBeGreaterThan(0);
    expect(dry.archipelagoDensity).toBeGreaterThan(0);
    expect(dry.globalMoisture).toBeLessThan(applied.globalMoisture);
  });
});
