import { describe, expect, it } from "vitest";
import { CHUNK_GRID_SIZE, chunkPatch, chunkVertexDirection } from "../chunk";
import { cubeFacePoint, spherifyCube } from "../cubeSphere";
import { createPlanet, defaultPlanetParams } from "../index";
import type { PlanetParams } from "../params";
import { applyPlanetPreset, planetPreset } from "../presets";
import { sampleDirection } from "../sample";
import type { Vec3 } from "../noise/domainWarp";
import { angularDistance } from "../vec3";
import { prepareChunkFeatures } from "./compose";
import {
  CRATER_SIZE_EXPONENT,
  MAX_CRATER_COUNT,
  applyCraterList,
  complexCraterDiameter,
  craterCount,
  craterLayer,
  craterLodFade,
  craterProfile,
  craterStamp,
  type Crater,
} from "./craters";
import { FEATURE_LAYERS } from "./registry";
import { createSphereHash } from "./sphereHash";
import type { FeatureStamp } from "./layer";

function withParams(patch: Partial<PlanetParams>): PlanetParams {
  return { ...defaultPlanetParams(), ...patch };
}

function craterParams(patch: Partial<PlanetParams> = {}): PlanetParams {
  return withParams({
    seed: 7,
    craterDensity: 1,
    craterMinSize: 400,
    craterMaxSize: 12_000,
    craterAge: 1,
    craterDepthRatio: 0.16,
    craterRim: 0.2,
    ...patch,
  });
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function diameterCdf(diameter: number, min: number, max: number): number {
  const beta = 1 - CRATER_SIZE_EXPONENT;
  const low = min ** beta;
  const high = max ** beta;
  return (diameter ** beta - low) / (high - low);
}

function along(angle: number): Vec3 {
  return { x: Math.sin(angle), y: Math.cos(angle), z: 0 };
}

describe("feature layers", () => {
  it("lists craters, volcanoes, then canyons and keeps orders unique", () => {
    expect(FEATURE_LAYERS.map((layer) => layer.id)).toEqual([
      "craters",
      "volcanoes",
      "canyons",
      "islands",
      "dunes",
      "salt",
    ]);
    const orders = FEATURE_LAYERS.map((layer) => layer.order);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    expect(new Set(orders).size).toBe(orders.length);
  });
});

describe("crater field", () => {
  it("is a pure function of the crater parameters", () => {
    const params = craterParams();
    const first = craterLayer.generate(params).stamps;
    craterLayer.generate(craterParams({ seed: 99 }));
    const second = craterLayer.generate(params).stamps;
    expect(second.map((stamp) => (stamp as Crater).diameter)).toEqual(
      first.map((stamp) => (stamp as Crater).diameter),
    );
    expect(second.map((stamp) => stamp.age)).toEqual(first.map((stamp) => stamp.age));
    expect(second.map((stamp) => stamp.direction)).toEqual(first.map((stamp) => stamp.direction));
    const planet = createPlanet(params);
    const dir = { x: 0.2, y: 0.5, z: 0.3 };
    expect(createPlanet(params).sample(dir)).toEqual(planet.sample(dir));
    expect(createPlanet(craterParams({ seed: 3 })).sample(dir).height).not.toBe(
      planet.sample(dir).height,
    );
  });

  it("leaves the default planet uncratered", () => {
    expect(craterLayer.generate(defaultPlanetParams()).stamps).toHaveLength(0);
    expect(craterCount(defaultPlanetParams())).toBe(0);
  });

  it("follows the configured power law and caps the stamp count", () => {
    const params = craterParams();
    const stamps = craterLayer.generate(params).stamps;
    expect(stamps).toHaveLength(craterCount(params));
    expect(stamps.length).toBe(2000);
    const min = params.craterMinSize;
    const max = params.craterMaxSize;
    const diameters = stamps.map((stamp) => (stamp as Crater).diameter).sort((a, b) => a - b);
    let gap = 0;
    for (let i = 0; i < diameters.length; i++) {
      const theoretical = diameterCdf(diameters[i] ?? min, min, max);
      gap = Math.max(
        gap,
        Math.abs((i + 1) / diameters.length - theoretical),
        Math.abs(i / diameters.length - theoretical),
      );
    }
    expect(gap).toBeLessThan(0.05);
    const small = diameters.filter((diameter) => diameter < 1_000).length;
    const large = diameters.filter((diameter) => diameter > 6_000).length;
    expect(small).toBeGreaterThan(large * 8);
    const doubled = craterLayer.generate(craterParams({ craterDensity: 2 })).stamps;
    expect(doubled).toHaveLength(4000);
    const capped = craterLayer.generate(craterParams({ craterDensity: 4, radius: 500_000 })).stamps;
    expect(capped).toHaveLength(MAX_CRATER_COUNT);
  });

  it("biases age without changing the diameter draw", () => {
    const ancient = craterLayer.generate(craterParams({ craterAge: 0.4 })).stamps;
    const fresh = craterLayer.generate(craterParams({ craterAge: 3 })).stamps;
    expect(mean(ancient.map((stamp) => stamp.age))).toBeGreaterThan(
      mean(fresh.map((stamp) => stamp.age)) + 0.15,
    );
    expect(ancient.map((stamp) => (stamp as Crater).diameter)).toEqual(
      fresh.map((stamp) => (stamp as Crater).diameter),
    );
  });

  it("builds simple bowls and complex craters on either side of the size threshold", () => {
    const params = craterParams();
    const threshold = complexCraterDiameter(params);
    const stamps = craterLayer.generate(params).stamps as Crater[];
    const complex = stamps.filter((stamp) => stamp.complex);
    const simple = stamps.filter((stamp) => !stamp.complex);
    expect(complex.length).toBeGreaterThan(0);
    expect(simple.length).toBeGreaterThan(complex.length);
    expect(complex.every((stamp) => stamp.diameter >= threshold)).toBe(true);
    expect(simple.every((stamp) => stamp.diameter < threshold)).toBe(true);
    const old = stamps.reduce((oldest, stamp) => (stamp.age > oldest.age ? stamp : oldest));
    const young = stamps.reduce((newest, stamp) => (stamp.age < newest.age ? stamp : newest));
    expect(old.depth / old.diameter).toBeLessThan(young.depth / young.diameter);
  });

  it("keeps the radial profile continuous through the rim and the ejecta edge", () => {
    for (const complex of [false, true]) {
      const depth = 400;
      const rim = 80;
      const outer = 1.65;
      const steps = 480;
      const samples: number[] = [];
      for (let i = 0; i <= steps; i++)
        samples.push(craterProfile((i / steps) * (outer + 0.2), complex, depth, rim, outer));
      let worst = 0;
      for (let i = 1; i < samples.length; i++) {
        worst = Math.max(worst, Math.abs((samples[i] ?? 0) - (samples[i - 1] ?? 0)));
      }
      expect(worst).toBeLessThan(depth * 0.08);
      expect(craterProfile(0, complex, depth, rim, outer)).toBeCloseTo(
        complex ? -depth + depth * 0.32 : -depth,
        6,
      );
      expect(craterProfile(1, complex, depth, rim, outer)).toBeCloseTo(rim, 6);
      expect(craterProfile(outer, complex, depth, rim, outer)).toBe(0);
      expect(Math.abs(craterProfile(0.999, complex, depth, rim, outer) - rim)).toBeLessThan(0.2);
      expect(Math.abs(craterProfile(1.001, complex, depth, rim, outer) - rim)).toBeLessThan(0.2);
    }
  });

  it("cuts an older bowl with a newer one of similar size and dents with a smaller one", () => {
    const radius = 50_000;
    const center = { x: 0, y: 1, z: 0 };
    const base = 1_000;
    const context = { params: craterParams({ radius }), baseHeight: base };
    const older = craterStamp({
      id: 0,
      direction: center,
      age: 0.8,
      diameter: 10_000,
      depth: 2_000,
      rim: 200,
      ejectaOuter: 1.4,
      complex: false,
      planetRadius: radius,
    });
    const dent = craterStamp({
      id: 1,
      direction: center,
      age: 0.1,
      diameter: 3_000,
      depth: 500,
      rim: 80,
      ejectaOuter: 1.4,
      complex: false,
      planetRadius: radius,
    });
    const cut = craterStamp({
      id: 1,
      direction: center,
      age: 0.1,
      diameter: 12_000,
      depth: 1_500,
      rim: 180,
      ejectaOuter: 1.4,
      complex: false,
      planetRadius: radius,
    });
    expect(applyCraterList(center, base, [older, dent], context)).toBeCloseTo(
      base - 2_000 - 500,
      4,
    );
    expect(applyCraterList(center, base, [older, cut], context)).toBeCloseTo(base - 1_500, 4);
    const samples: number[] = [];
    const span = cut.rimAngle * cut.ejectaOuter * 1.3;
    for (let i = 0; i <= 90; i++) {
      const dir = along(-span + (2 * span * i) / 90);
      samples.push(applyCraterList(dir, base, [older, cut], context));
    }
    let worst = 0;
    for (let i = 1; i < samples.length; i++) {
      worst = Math.max(worst, Math.abs((samples[i] ?? 0) - (samples[i - 1] ?? 0)));
    }
    expect(worst).toBeLessThan(400);
  });

  it("fades craters that are smaller than the chunk grid and keeps the fade smooth", () => {
    const radius = 50_000;
    const crater = craterStamp({
      id: 0,
      direction: { x: 0, y: 1, z: 0 },
      age: 0,
      diameter: 800,
      depth: 160,
      rim: 30,
      ejectaOuter: 1.5,
      complex: false,
      planetRadius: radius,
    });
    const base = 0;
    const context = { params: craterParams({ radius }), baseHeight: base };
    const full = applyCraterList(crater.direction, base, [crater], context);
    const hidden = applyCraterList(crater.direction, base, [crater], {
      ...context,
      gridStepMeters: crater.diameter,
    });
    const partial = applyCraterList(crater.direction, base, [crater], {
      ...context,
      gridStepMeters: crater.diameter / 4,
    });
    expect(full).toBeCloseTo(-160, 4);
    expect(hidden).toBe(0);
    expect(partial).toBeLessThan(-20);
    expect(partial).toBeGreaterThan(full);
    expect(craterLodFade(800, undefined)).toBe(1);
    let previous = 0;
    for (let step = 800; step >= 40; step -= 20) {
      const height = applyCraterList(crater.direction, base, [crater], {
        ...context,
        gridStepMeters: step,
      });
      expect(height).toBeLessThanOrEqual(previous + 1e-6);
      previous = height;
    }
  });
});

describe("spherical feature index", () => {
  it("returns every stamp inside the query cap and none that miss it", () => {
    const placed: FeatureStamp[] = [
      { id: 0, direction: { x: 1, y: 0, z: 0 }, influence: 0.1, age: 0.2 },
      { id: 1, direction: { x: 0, y: 1, z: 0 }, influence: 0.4, age: 0.5 },
      { id: 2, direction: { x: -1, y: 0, z: 0 }, influence: 0.05, age: 0.9 },
    ];
    const hash = createSphereHash(placed);
    const east = hash.query({ x: 1, y: 0, z: 0 }, 0).map((stamp) => stamp.id);
    expect(east).toContain(0);
    expect(east).not.toContain(2);
    const nearPole = { x: 0.15, y: 0.99, z: 0 };
    const poleScale = Math.hypot(nearPole.x, nearPole.y, nearPole.z);
    nearPole.x /= poleScale;
    nearPole.y /= poleScale;
    expect(hash.query(nearPole, 0).map((stamp) => stamp.id)).toContain(1);

    const generated = craterLayer.generate(craterParams()).stamps;
    const index = createSphereHash(generated);
    const queries: Array<{ direction: Vec3; radius: number }> = [
      { direction: { x: 1, y: 0, z: 0 }, radius: 0 },
      { direction: { x: 0, y: -1, z: 0 }, radius: 0.15 },
      { direction: { x: 0.4, y: 0.4, z: 0.8 }, radius: 0.35 },
      { direction: { x: -0.2, y: 0.3, z: -0.9 }, radius: 0.05 },
    ];
    for (const query of queries) {
      const direction = {
        x: query.direction.x,
        y: query.direction.y,
        z: query.direction.z,
      };
      const scale = Math.hypot(direction.x, direction.y, direction.z);
      direction.x /= scale;
      direction.y /= scale;
      direction.z /= scale;
      const found = index.query(direction, query.radius);
      const ids = new Set(found.map((stamp) => stamp.id));
      expect(ids.size).toBe(found.length);
      for (const stamp of found) {
        expect(angularDistance(direction, stamp.direction)).toBeLessThanOrEqual(
          query.radius + stamp.influence + 1e-4,
        );
      }
      for (const stamp of generated) {
        const distance = angularDistance(direction, stamp.direction);
        if (distance <= query.radius + stamp.influence) {
          expect(ids.has(stamp.id)).toBe(true);
        }
        if (distance <= query.radius) expect(ids.has(stamp.id)).toBe(true);
      }
    }
  });
});

describe("craters in chunks", () => {
  const preset = planetPreset("moon");
  if (!preset) throw new Error("missing moon preset");
  const moon = applyPlanetPreset(withParams({ seed: 4 }), preset);

  it("matches a full-detail sample once the grid can resolve the bowls", () => {
    const planet = createPlanet(moon);
    const request = { face: 1 as const, lod: 11, x: 80, y: 140 };
    const chunk = planet.buildChunk(request);
    const center = ((CHUNK_GRID_SIZE - 1) / 2) * CHUNK_GRID_SIZE + (CHUNK_GRID_SIZE - 1) / 2;
    const direction = chunkVertexDirection(request, center);
    expect(chunk.height[center]).toBeCloseTo(planet.sample(direction).height, 2);
  });

  it("uses the chunk grid step, so a coarse patch is not the full-detail field", () => {
    const planet = createPlanet(moon);
    const request = { face: 0 as const, lod: 1, x: 0, y: 1 };
    const chunk = planet.buildChunk(request);
    const { u0, u1, v0, v1 } = chunkPatch(request);
    const midV = (v0 + v1) / 2;
    const edge =
      planet.params.radius *
      angularDistance(
        spherifyCube(cubeFacePoint(request.face, u0, midV)),
        spherifyCube(cubeFacePoint(request.face, u1, midV)),
      );
    const gridStep = edge / (CHUNK_GRID_SIZE - 1);
    let worst = 0;
    let fadedSomewhere = false;
    for (let index = 0; index < CHUNK_GRID_SIZE * CHUNK_GRID_SIZE; index += 11) {
      const dir = chunkVertexDirection(request, index);
      const detail = sampleDirection(moon, dir, planet.bake, { gridStepMeters: gridStep }).height;
      const full = planet.sample(dir).height;
      worst = Math.max(worst, Math.abs((chunk.height[index] ?? 0) - detail));
      if (Math.abs(full - detail) > 1) fadedSomewhere = true;
    }
    expect(worst).toBeLessThan(0.05);
    expect(fadedSomewhere).toBe(true);
  });

  it("only keeps stamps that can reach the chunk", () => {
    const request = { face: 2 as const, lod: 5, x: 3, y: 9 };
    const center = chunkVertexDirection(
      request,
      ((CHUNK_GRID_SIZE - 1) / 2) * CHUNK_GRID_SIZE + (CHUNK_GRID_SIZE - 1) / 2,
    );
    const corner = chunkVertexDirection(request, 0);
    const radius = angularDistance(center, corner);
    const edge =
      moon.radius *
      angularDistance(
        chunkVertexDirection(request, 0),
        chunkVertexDirection(request, CHUNK_GRID_SIZE - 1),
      );
    const prepared = prepareChunkFeatures(moon, center, radius, edge / (CHUNK_GRID_SIZE - 1));
    const nearby = prepared.get("craters") ?? [];
    const all = craterLayer.generate(moon).stamps;
    expect(nearby.length).toBeGreaterThan(0);
    expect(nearby.length).toBeLessThan(all.length / 5);
    for (const stamp of nearby) {
      expect(angularDistance(center, stamp.direction)).toBeLessThanOrEqual(
        radius + stamp.influence + 1e-4,
      );
    }
  });

  it("stays near the cost of the same chunk with craters disabled", () => {
    const bare = { ...moon, craterDensity: 0 };
    const requests = [
      { face: 0 as const, lod: 0, x: 0, y: 0 },
      { face: 3 as const, lod: 4, x: 2, y: 5 },
      { face: 5 as const, lod: 8, x: 40, y: 70 },
    ];
    const craterPlanet = createPlanet(moon);
    const barePlanet = createPlanet(bare);
    for (const request of requests) {
      craterPlanet.buildChunk(request);
      barePlanet.buildChunk(request);
    }
    const time = (planet: { buildChunk: (request: (typeof requests)[number]) => void }) => {
      const started = performance.now();
      for (const request of requests) planet.buildChunk(request);
      return performance.now() - started;
    };
    const withCraters = time(craterPlanet);
    const without = time(barePlanet);
    expect(withCraters).toBeLessThan(Math.max(without * 3, without + 40));
  });
});
