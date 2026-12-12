import { describe, expect, it } from "vitest";
import { CHUNK_GRID_SIZE, chunkVertexDirection } from "../chunk";
import type { ChunkRequest } from "../chunk";
import { climateBake, sampleClimate } from "../climate/bake";
import { climateNeighbors } from "../climate/grid";
import { cubeFaceIndex, cubeFacePoint, spherifyCube } from "../cubeSphere";
import { biomeIndex } from "../data/biomes";
import { MATERIAL_BASALT, MATERIAL_SALT, MATERIAL_SAND } from "../data/materials";
import { createPlanet, defaultPlanetParams } from "../index";
import type { PlanetParams } from "../params";
import { applyPlanetPreset, planetPreset } from "../presets";
import { getGlobalBake } from "../tectonics/bake";
import { BoundaryKind, createPlateModel } from "../tectonics/plates";
import type { Vec3 } from "../noise/domainWarp";
import { angularDistance, normalize } from "../vec3";
import { DUNE_CREST_M, duneEnergy, duneLod, duneShape, duneWeights, duneLayer } from "./dunes";
import { IslandKind, islandLayer, islandProfile, shelfProfile } from "./islands";
import type { CoastStamp } from "./islands";
import { saltClimateAllows, saltLayer, saltProfile } from "./salt";
import type { SaltFlat } from "./salt";

const DESERT = biomeIndex("desert");
const OCEAN = biomeIndex("ocean");
const RAINFOREST = biomeIndex("tropical_rainforest");
const TEMPERATE = biomeIndex("temperate_forest");
const BOREAL = biomeIndex("boreal_forest");

function surfaceParams(overrides: Partial<PlanetParams> = {}): PlanetParams {
  const preset = planetPreset("dunes");
  if (!preset) throw new Error("missing dune preset");
  return {
    ...applyPlanetPreset({ ...defaultPlanetParams(), seed: 11 }, preset),
    ...overrides,
  };
}

function fibonacci(count: number): Vec3[] {
  const dirs: Vec3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let index = 0; index < count; index++) {
    const y = 1 - ((index + 0.5) / count) * 2;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * index;
    dirs.push({ x: ring * Math.cos(theta), y, z: ring * Math.sin(theta) });
  }
  return dirs;
}

function geodesic(origin: Vec3, tangent: Vec3, angle: number): Vec3 {
  const radial = origin.x * tangent.x + origin.y * tangent.y + origin.z * tangent.z;
  const flat = {
    x: tangent.x - origin.x * radial,
    y: tangent.y - origin.y * radial,
    z: tangent.z - origin.z * radial,
  };
  const len = Math.hypot(flat.x, flat.y, flat.z);
  if (!(len > 1e-8)) return origin;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle) / len;
  return normalize({
    x: origin.x * cosine + flat.x * sine,
    y: origin.y * cosine + flat.y * sine,
    z: origin.z * cosine + flat.z * sine,
  });
}

function tileFor(direction: Vec3, lod: number): ChunkRequest {
  const face = cubeFaceIndex(direction);
  const tiles = 2 ** lod;
  let bestX = 0;
  let bestY = 0;
  let best = Infinity;
  for (let y = 0; y < tiles; y++) {
    for (let x = 0; x < tiles; x++) {
      const u = -1 + (2 * x + 1) / tiles;
      const v = -1 + (2 * y + 1) / tiles;
      const point = spherifyCube(cubeFacePoint(face, u, v));
      const distance = angularDistance(point, direction);
      if (distance < best) {
        best = distance;
        bestX = x;
        bestY = y;
      }
    }
  }
  return { face, lod, x: bestX, y: bestY };
}

function expectSharedEdge(
  params: PlanetParams,
  direction: Vec3,
  lod: number,
  matchSample: boolean,
) {
  const planet = createPlanet(params);
  const request = tileFor(direction, lod);
  const tiles = 2 ** request.lod;
  const left = request.x >= tiles - 1 ? { ...request, x: request.x - 1 } : request;
  const right = { ...left, x: left.x + 1 };
  const chunkA = planet.buildChunk(left);
  const chunkB = planet.buildChunk(right);
  for (let j = 0; j < CHUNK_GRID_SIZE; j++) {
    const edgeA = j * CHUNK_GRID_SIZE + (CHUNK_GRID_SIZE - 1);
    const edgeB = j * CHUNK_GRID_SIZE;
    // Dune LOD fade follows each chunk's grid step. Adjacent tiles on a cube
    // face are not the same width, so a crest on the shared edge can differ.
    // Fine tiles stay within about a decimeter. A coarse tile can disagree by
    // under a meter. A real crack is many meters.
    const tolerance = request.lod >= 6 ? 0.12 : 1;
    expect(Math.abs((chunkA.height[edgeA] ?? 0) - (chunkB.height[edgeB] ?? 0))).toBeLessThan(
      tolerance,
    );
    if (!matchSample) continue;
    const sampleDirection = chunkVertexDirection(left, edgeA);
    expect(
      Math.abs((chunkA.height[edgeA] ?? 0) - planet.sample(sampleDirection).height),
    ).toBeLessThan(tolerance);
  }
}

describe("dune field", () => {
  it("is deterministic and stays off until amount is positive", () => {
    const params = surfaceParams();
    const first = duneLayer.generate(params).stamps;
    duneLayer.generate(surfaceParams({ seed: 4 }));
    const second = duneLayer.generate(params).stamps;
    expect(second).toEqual(first);
    const planet = createPlanet(params);
    const again = createPlanet(params);
    const direction = { x: 0.2, y: 0.5, z: 0.4 };
    expect(again.sample(direction)).toEqual(planet.sample(direction));
    expect(duneLayer.generate(defaultPlanetParams()).stamps).toHaveLength(0);
    expect(saltLayer.generate(defaultPlanetParams()).stamps).toHaveLength(0);
    expect(islandLayer.generate(defaultPlanetParams()).stamps).toHaveLength(0);
  });

  it("uses star dunes in weak wind and linear dunes when the wind is steady", () => {
    expect(duneWeights(0.05).star).toBeGreaterThan(0.8);
    expect(duneWeights(0.52).crescent).toBeGreaterThan(0.5);
    expect(duneWeights(1.3).linear).toBeGreaterThan(0.8);
    const calm = defaultPlanetParams();
    let horse = 0;
    let trades = 0;
    for (let index = 0; index < 12; index++) {
      const theta = (index / 12) * Math.PI * 2;
      const latitude = (30 * Math.PI) / 180;
      horse += duneEnergy(calm, {
        x: Math.cos(theta) * Math.cos(latitude),
        y: Math.sin(latitude),
        z: Math.sin(theta) * Math.cos(latitude),
      });
      trades += duneEnergy(calm, { x: Math.cos(theta), y: 0, z: Math.sin(theta) });
    }
    expect(horse).toBeLessThan(trades * 0.75);
    expect(duneLod(1_500, undefined)).toBe(1);
    expect(duneLod(1_500, 2_000)).toBe(0);
    expect(duneLod(1_500, 40)).toBe(1);
  });

  it("aligns linear ridges with the wind", () => {
    const direction = { x: 1, y: 0, z: 0 };
    const wind = { x: 0, y: 0, z: 1 };
    const across = { x: 0, y: 1, z: 0 };
    let along = 0;
    let cross = 0;
    let previousAlong = duneShape(3, direction, wind, 1.4, 2_000, 50_000);
    let previousCross = previousAlong;
    for (let index = 1; index <= 8; index++) {
      const step = (index / 8) * (2_000 / 50_000);
      const alongValue = duneShape(3, geodesic(direction, wind, step), wind, 1.4, 2_000, 50_000);
      const crossValue = duneShape(3, geodesic(direction, across, step), wind, 1.4, 2_000, 50_000);
      along += Math.abs(alongValue - previousAlong);
      cross += Math.abs(crossValue - previousCross);
      previousAlong = alongValue;
      previousCross = crossValue;
    }
    expect(cross).toBeGreaterThan(along * 2);
  });

  it("adds dune height only where the climate is desert", () => {
    const on = surfaceParams({ saltFlatFrequency: 0, archipelagoDensity: 0, shelfWidth: 0 });
    const off = surfaceParams({
      duneAmount: 0,
      saltFlatFrequency: 0,
      archipelagoDensity: 0,
      shelfWidth: 0,
    });
    const withDunes = createPlanet(on);
    const plain = createPlanet(off);
    let desertHits = 0;
    let blocked = 0;
    for (const direction of fibonacci(160)) {
      const duneSample = withDunes.sample(direction);
      const plainSample = plain.sample(direction);
      const delta = Math.abs(duneSample.height - plainSample.height);
      if (delta > 0.5) {
        expect(plainSample.biomeId === DESERT || plainSample.secondaryBiomeId === DESERT).toBe(
          true,
        );
      }
      if (delta > 8) {
        expect(plainSample.biomeId).toBe(DESERT);
        desertHits += 1;
      }
      const vegetated =
        plainSample.biomeId === RAINFOREST ||
        plainSample.biomeId === TEMPERATE ||
        plainSample.biomeId === BOREAL ||
        plainSample.biomeId === OCEAN;
      if (vegetated && plainSample.secondaryBiomeId !== DESERT) {
        expect(delta).toBeLessThan(0.05);
        blocked += 1;
      }
      if (duneSample.materialId === MATERIAL_SAND) {
        expect(plainSample.biomeId === DESERT || plainSample.secondaryBiomeId === DESERT).toBe(
          true,
        );
      }
    }
    expect(desertHits).toBeGreaterThan(0);
    expect(blocked).toBeGreaterThan(0);
    const crest = DUNE_CREST_M * on.duneAmount;
    for (const direction of fibonacci(40)) {
      const delta = Math.abs(withDunes.sample(direction).height - plain.sample(direction).height);
      expect(delta).toBeLessThanOrEqual(crest + 0.01);
    }
  });
});

describe("salt flats", () => {
  const params = surfaceParams();

  it("keeps a flat floor and a zero rim", () => {
    expect(saltProfile(0)).toBe(1);
    expect(saltProfile(0.4)).toBe(1);
    expect(saltProfile(1)).toBe(0);
    expect(saltProfile(1.2)).toBe(0);
    let previous = 1;
    for (let index = 1; index <= 40; index++) {
      const value = saltProfile(index / 40);
      expect(value).toBeLessThanOrEqual(previous + 1e-6);
      previous = value;
    }
  });

  it("places flats only in arid basins and flattens the floor", () => {
    const stamps = saltLayer.generate(params).stamps as SaltFlat[];
    expect(stamps.length).toBeGreaterThan(0);
    const bake = climateBake(params);
    const neighbors = climateNeighbors(bake.resolution);
    for (const stamp of stamps) {
      const floor = bake.seaRelativeHeight[stamp.cell] ?? 0;
      expect(floor).toBeGreaterThan(0);
      const climate = sampleClimate(params, stamp.direction, floor);
      expect(saltClimateAllows(climate)).toBe(true);
      for (let side = 0; side < 4; side++) {
        const neighbor = neighbors[stamp.cell * 4 + side] ?? stamp.cell;
        expect(bake.seaRelativeHeight[neighbor] ?? 0).toBeGreaterThan(floor);
      }
    }
    const planet = createPlanet(params);
    const stamp = stamps[0];
    if (!stamp) throw new Error("missing salt flat");
    const center = planet.sample(stamp.direction);
    expect(center.materialId).toBe(MATERIAL_SALT);
    expect(center.featureMask).toBeGreaterThan(0.5);
    const inland = geodesic(
      stamp.direction,
      { x: -stamp.direction.y, y: stamp.direction.x, z: 0 },
      stamp.influence * 0.25,
    );
    expect(planet.sample(inland).height).toBeCloseTo(center.height, 3);
    // Shelves replace the old broad ramp, so eighty samples may never clear
    // 1,600 m. The highest of them is still well above a salt pan.
    let highest = Number.NEGATIVE_INFINITY;
    let highMask = 1;
    for (const direction of fibonacci(80)) {
      const sample = planet.sample(direction);
      if (sample.seaRelativeHeight <= highest) continue;
      highest = sample.seaRelativeHeight;
      highMask = sample.featureMask;
    }
    expect(highest).toBeGreaterThan(400);
    expect(highMask).toBeLessThan(0.5);
  });
});

describe("shelves and island chains", () => {
  const params = surfaceParams();

  it("ramps a shelf to zero and holds an island top", () => {
    expect(shelfProfile(0)).toBe(1);
    expect(shelfProfile(1)).toBe(0);
    expect(islandProfile(0)).toBe(1);
    expect(islandProfile(0.4)).toBe(1);
    expect(islandProfile(1)).toBe(0);
  });

  it("lifts a shallow shelf without breaching sea level and keeps hotspot islets on the plume", () => {
    const quiet = surfaceParams({
      shelfWidth: 0,
      archipelagoDensity: 0,
      duneAmount: 0,
      saltFlatFrequency: 0,
    });
    const shelves = surfaceParams({ archipelagoDensity: 0, duneAmount: 0, saltFlatFrequency: 0 });
    const stamps = islandLayer.generate(shelves).stamps as CoastStamp[];
    const shelf = stamps.find((stamp) => stamp.kind === IslandKind.shelf);
    expect(shelf).toBeDefined();
    if (!shelf) return;
    const plain = createPlanet(quiet);
    const coast = createPlanet(shelves);
    const axis = Math.abs(shelf.direction.y) < 0.85 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    const east = normalize({
      x: axis.y * shelf.direction.z - axis.z * shelf.direction.y,
      y: axis.z * shelf.direction.x - axis.x * shelf.direction.z,
      z: axis.x * shelf.direction.y - axis.y * shelf.direction.x,
    });
    const north = {
      x: shelf.direction.y * east.z - shelf.direction.z * east.y,
      y: shelf.direction.z * east.x - shelf.direction.x * east.z,
      z: shelf.direction.x * east.y - shelf.direction.y * east.x,
    };
    let bestGain = 0;
    let offshore = shelf.direction;
    for (let index = 0; index < 12; index++) {
      const angle = (index / 12) * Math.PI * 2;
      const tangent = {
        x: east.x * Math.cos(angle) + north.x * Math.sin(angle),
        y: east.y * Math.cos(angle) + north.y * Math.sin(angle),
        z: east.z * Math.cos(angle) + north.z * Math.sin(angle),
      };
      const direction = geodesic(shelf.direction, tangent, shelf.influence * 0.55);
      const before = plain.sample(direction).height;
      const after = coast.sample(direction);
      const gain = after.height - before;
      if (gain > bestGain) {
        bestGain = gain;
        offshore = direction;
      }
    }
    expect(bestGain).toBeGreaterThan(20);
    expect(coast.sample(offshore).seaRelativeHeight).toBeLessThan(-10);

    const islands = islandLayer.generate(params).stamps as CoastStamp[];
    const model = createPlateModel(params);
    const hotspotStamps = islands.filter((stamp) => stamp.kind === IslandKind.hotspot);
    expect(hotspotStamps.length).toBeGreaterThan(0);
    for (const stamp of hotspotStamps) {
      const hotspot = model.hotspots.find((item) => item.id === stamp.hotspotId);
      expect(hotspot).toBeDefined();
      if (!hotspot) continue;
      expect(angularDistance(stamp.direction, hotspot.site)).toBeLessThan(hotspot.radius);
    }
    const arcs = islands.filter((stamp) => stamp.kind === IslandKind.arc);
    expect(arcs.length).toBeGreaterThan(0);
    const bake = getGlobalBake(params);
    let onArc = 0;
    for (const stamp of arcs) {
      const sample = bake.sample(stamp.direction);
      const inLobe = sample.boundaryDistance < 0.42;
      if (sample.boundary === BoundaryKind.subduction && inLobe) onArc += 1;
    }
    expect(onArc).toBeGreaterThan(arcs.length * 0.5);
    const planet = createPlanet(params);
    const land = arcs.find((stamp) => planet.sample(stamp.direction).seaRelativeHeight > 0);
    expect(land).toBeDefined();
    if (!land) return;
    const emerged = planet.sample(land.direction);
    expect(emerged.seaRelativeHeight).toBeGreaterThan(0);
    expect(emerged.materialId === MATERIAL_BASALT || emerged.biomeId === biomeIndex("beach")).toBe(
      true,
    );
  });
});

describe("surface chunks", () => {
  const params = surfaceParams();

  it("matches across chunk borders for dunes, salt, and islands", () => {
    const planet = createPlanet(params);
    let desert: Vec3 | undefined;
    let emerged: Vec3 | undefined;
    for (const direction of fibonacci(100)) {
      const sample = planet.sample(direction);
      if (!desert && sample.biomeId === DESERT && sample.materialId === MATERIAL_SAND)
        desert = direction;
      if (
        !emerged &&
        sample.seaRelativeHeight > 20 &&
        sample.seaRelativeHeight < 700 &&
        sample.materialId === MATERIAL_BASALT
      ) {
        emerged = direction;
      }
      if (desert && emerged) break;
    }
    expect(desert).toBeDefined();
    if (desert) {
      expectSharedEdge(params, desert, 6, true);
      expectSharedEdge(params, desert, 3, false);
    }
    const salt = saltLayer.generate(params).stamps[0];
    expect(salt).toBeDefined();
    if (salt) expectSharedEdge(params, salt.direction, 6, true);
    expect(emerged).toBeDefined();
    if (emerged) expectSharedEdge(params, emerged, 6, true);
  });
});
