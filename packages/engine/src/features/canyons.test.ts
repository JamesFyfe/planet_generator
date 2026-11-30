import { describe, expect, it, beforeAll } from "vitest";
import { CHUNK_GRID_SIZE, chunkVertexDirection } from "../chunk";
import type { ChunkRequest } from "../chunk";
import { cubeFaceIndex, cubeFacePoint, spherifyCube } from "../cubeSphere";
import { biomeIndex } from "../data/biomes";
import { MATERIAL_STRATIFIED } from "../data/materials";
import { createPlanet, defaultPlanetParams } from "../index";
import type { Planet } from "../planet";
import type { PlanetParams } from "../params";
import { terrainRelief } from "../tectonics/fields";
import type { Vec3 } from "../noise/domainWarp";
import { BoundaryKind } from "../tectonics/plates";
import { angularDistance, normalize, scale } from "../vec3";
import { prepareChunkFeatures } from "./compose";
import {
  CANYON_LAYER_ORDER,
  CanyonKind,
  type CanyonSegment,
  applyCanyonList,
  canyonAlongProfile,
  canyonCrossProfile,
  canyonLayer,
  canyonLod,
  canyonMinFloor,
  canyonSegment,
  canyonWidthScale,
} from "./canyons";
import type { FeatureIndex } from "./layer";

function canyonParams(overrides: Partial<PlanetParams> = {}): PlanetParams {
  return {
    ...defaultPlanetParams(),
    seed: 3,
    seaLevel: -4_800,
    globalMoisture: 0.18,
    temperatureOffset: 6,
    continentalFraction: 0.58,
    tectonicActivity: 1.15,
    riftDepth: 450,
    canyonCount: 10,
    canyonMaxLength: 100_000,
    canyonDepth: 900,
    canyonWidth: 5_000,
    canyonWallSteepness: 0.75,
    canyonMeander: 0.45,
    detailStrength: 0.2,
    craterDensity: 0,
    volcanoDensity: 0,
    ...overrides,
  };
}

function equator(angle: number): Vec3 {
  return { x: Math.cos(angle), y: 0, z: Math.sin(angle) };
}

function synthetic(overrides: Partial<Parameters<typeof canyonSegment>[0]> = {}): CanyonSegment {
  const params = canyonParams();
  return canyonSegment({
    id: 0,
    canyonId: 0,
    kind: CanyonKind.erosional,
    a: equator(0),
    b: equator(0.08),
    s0: 0,
    s1: 1,
    depth: params.canyonDepth,
    width: params.canyonWidth,
    steep: 0.75,
    floorSlope: 0,
    steps: 5,
    floor: 0.16,
    phase: 0.4,
    planetRadius: params.radius,
    ...overrides,
  });
}

function context(params: PlanetParams, baseHeight: number, gridStepMeters?: number) {
  return { params, baseHeight, gridStepMeters };
}

describe("canyon profile", () => {
  const shape = { steep: 0.75, floorSlope: 0, steps: 5, floor: 0.16 };
  const rift = { steep: 0.45, floorSlope: 0, steps: 2, floor: 0.52 };

  it("tapers along the path and stays continuous", () => {
    expect(canyonAlongProfile(0)).toBe(0);
    expect(canyonAlongProfile(1)).toBe(0);
    expect(canyonAlongProfile(0.5)).toBeCloseTo(1, 5);
    expect(canyonWidthScale(0.5)).toBeGreaterThan(canyonWidthScale(0.05));
    let previous = canyonAlongProfile(0);
    for (let i = 1; i <= 200; i++) {
      const value = canyonAlongProfile(i / 200);
      expect(Math.abs(value - previous)).toBeLessThan(0.05);
      previous = value;
    }
  });

  it("keeps a continuous wall that is deepest on the centerline", () => {
    expect(canyonCrossProfile(0, 0, shape)).toBeCloseTo(1, 5);
    expect(canyonCrossProfile(1, 0, shape)).toBe(0);
    expect(canyonCrossProfile(0.04, 0, shape)).toBeCloseTo(1, 2);
    let previous = 1;
    let flat = 0;
    let longestFlat = 0;
    for (let i = 1; i <= 400; i++) {
      const value = canyonCrossProfile(i / 400, 0.2, shape);
      expect(value).toBeLessThanOrEqual(1 + 1e-6);
      expect(Math.abs(value - previous)).toBeLessThan(0.2);
      if (Math.abs(value - previous) < 1e-4 && i / 400 > shape.floor) flat += 1;
      else {
        longestFlat = Math.max(longestFlat, flat);
        flat = 0;
      }
      previous = value;
    }
    expect(Math.max(longestFlat, flat)).toBeGreaterThan(4);
    const wall = canyonCrossProfile(0.55, 0, { ...shape, steep: 1 });
    const gentle = canyonCrossProfile(0.55, 0, { ...shape, steep: 0 });
    expect(wall).toBeGreaterThan(gentle);
  });

  it("gives a rift a wider floor than an erosional slot", () => {
    const slot = { steep: 0.1, floorSlope: 0, steps: 5, floor: 0.16 };
    const graben = { steep: 0.4, floorSlope: 0, steps: 2, floor: 0.52 };
    expect(canyonCrossProfile(0.45, 0, graben)).toBeGreaterThan(canyonCrossProfile(0.45, 0, slot));
    expect(graben.floor).toBeGreaterThan(slot.floor);
    expect(graben.steps).toBeLessThan(slot.steps);
    expect(rift.floor).toBeGreaterThan(shape.floor);
  });

  it("never cuts below sea level or deeper than the depth slider", () => {
    const params = canyonParams({ seaLevel: 0, canyonDepth: 800 });
    const segment = synthetic({ depth: 800 });
    const floor = canyonMinFloor(params);
    expect(floor).toBe(0);
    const mid = segment.direction;
    const shallow = applyCanyonList(mid, 120, [segment], context(params, 120));
    const highland = applyCanyonList(mid, 5_000, [segment], context(params, 5_000));
    const ocean = applyCanyonList(mid, -40, [segment], context(params, -40));
    expect(shallow).toBeGreaterThanOrEqual(floor);
    expect(shallow).toBeLessThan(120);
    expect(highland).toBeGreaterThanOrEqual(5_000 - params.canyonDepth);
    expect(highland).toBeLessThan(5_000);
    expect(ocean).toBe(-40);
    for (let i = 0; i <= 24; i++) {
      const side = equator(0.04 + (i - 12) * 0.004);
      const lifted = { x: side.x, y: 0.01 * (i - 12), z: side.z };
      const point = normalize(lifted);
      const carved = applyCanyonList(point, 2_000, [segment], context(params, 2_000));
      expect(carved).toBeGreaterThanOrEqual(floor);
      expect(carved).toBeGreaterThanOrEqual(2_000 - params.canyonDepth - 1e-6);
      expect(carved).toBeLessThanOrEqual(2_000);
    }
  });

  it("stays continuous across a segment joint", () => {
    const params = canyonParams({ seaLevel: 0, canyonDepth: 700 });
    const join = equator(0.04);
    const first = synthetic({
      id: 0,
      a: equator(0),
      b: join,
      s0: 0,
      s1: 0.5,
      depth: 700,
      phase: 0.3,
    });
    const second = synthetic({
      id: 1,
      a: join,
      b: equator(0.08),
      s0: 0.5,
      s1: 1,
      depth: 700,
      phase: 0.3,
    });
    let previous = applyCanyonList(equator(0.01), 3_000, [first, second], context(params, 3_000));
    for (let i = 1; i <= 80; i++) {
      const point = equator(0.01 + (i / 80) * 0.06);
      const carved = applyCanyonList(point, 3_000, [first, second], context(params, 3_000));
      expect(Math.abs(carved - previous)).toBeLessThan(80);
      previous = carved;
    }
  });

  it("keeps a shallow scar when the grid is coarser than the canyon", () => {
    const params = canyonParams();
    const segment = synthetic();
    const full = applyCanyonList(segment.direction, 2_000, [segment], context(params, 2_000));
    const coarse = applyCanyonList(
      segment.direction,
      2_000,
      [segment],
      context(params, 2_000, segment.width * 1.4),
    );
    expect(2_000 - full).toBeGreaterThan(400);
    expect(2_000 - coarse).toBeGreaterThan(80);
    expect(canyonLod(segment.width, segment.width * 4).fade).toBe(0);
  });
});

describe("canyon field", () => {
  const params = canyonParams();
  let index: FeatureIndex;
  let planet: Planet;
  let bare: Planet;

  beforeAll(() => {
    index = canyonLayer.generate(params);
    planet = createPlanet(params);
    bare = createPlanet({ ...params, canyonCount: 0 });
  }, 180_000);

  function segments(): CanyonSegment[] {
    return index.stamps as CanyonSegment[];
  }

  it("is a pure function of the parameters and changes with the seed and the meander", () => {
    expect(canyonLayer.order).toBe(CANYON_LAYER_ORDER);
    const again = canyonLayer.generate(params).stamps as CanyonSegment[];
    expect(again.map((stamp) => stamp.direction)).toEqual(
      segments().map((stamp) => stamp.direction),
    );
    expect(again.map((stamp) => stamp.depth)).toEqual(segments().map((stamp) => stamp.depth));
    expect(again.map((stamp) => stamp.kind)).toEqual(segments().map((stamp) => stamp.kind));
    const other = canyonLayer.generate(canyonParams({ seed: 9 })).stamps;
    expect(other.map((stamp) => stamp.direction)).not.toEqual(
      segments().map((stamp) => stamp.direction),
    );
    const straight = canyonLayer.generate(canyonParams({ canyonMeander: 0 })).stamps;
    expect(straight.map((stamp) => stamp.direction)).not.toEqual(
      segments().map((stamp) => stamp.direction),
    );
    const quiet = canyonLayer.generate(canyonParams({ canyonCount: 0 }));
    expect(quiet.stamps).toEqual([]);
    const sample = planet.sample({ x: 0.2, y: 0.5, z: 0.3 });
    expect(sample).toEqual(planet.sample({ x: 0.2, y: 0.5, z: 0.3 }));
  });

  it("places both profiles on land and chains each path", () => {
    const stamps = segments();
    expect(stamps.length).toBeGreaterThan(8);
    expect(stamps.length).toBeLessThanOrEqual(10 * 28);
    const kinds = new Set(stamps.map((stamp) => stamp.kind));
    expect(kinds.has(CanyonKind.erosional)).toBe(true);
    expect(kinds.has(CanyonKind.rift) || kinds.has(CanyonKind.trench)).toBe(true);
    const rift = stamps.find((stamp) => stamp.kind === CanyonKind.rift);
    const trench = stamps.find((stamp) => stamp.kind === CanyonKind.trench);
    const carved = stamps.find((stamp) => stamp.kind === CanyonKind.erosional);
    expect(carved).toBeDefined();
    if (rift && carved) {
      expect(rift.floor).toBeGreaterThan(carved.floor);
      expect(rift.steps).toBeLessThan(carved.steps);
    }
    if (trench && rift) {
      expect(trench.steep).toBeGreaterThan(rift.steep);
      expect(trench.floor).toBeLessThan(rift.floor);
    }
    const ids = new Set(stamps.map((stamp) => stamp.canyonId));
    for (const id of ids) {
      const chain = stamps.filter((stamp) => stamp.canyonId === id).sort((a, b) => a.s0 - b.s0);
      expect(chain.length).toBeGreaterThan(0);
      const first = chain[0];
      const last = chain[chain.length - 1];
      expect(first?.s0).toBeCloseTo(0, 5);
      expect(last?.s1).toBeCloseTo(1, 5);
      for (let i = 1; i < chain.length; i++) {
        const prev = chain[i - 1];
        const next = chain[i];
        if (!prev || !next) continue;
        expect(next.s0).toBeCloseTo(prev.s1, 5);
        expect(angularDistance(prev.b, next.a)).toBeLessThan(1e-6);
      }
    }
    for (const stamp of stamps) {
      expect(bare.sample(stamp.a).seaRelativeHeight).toBeGreaterThan(40);
      expect(bare.sample(stamp.b).seaRelativeHeight).toBeGreaterThan(40);
      expect(stamp.depth).toBeLessThanOrEqual(params.canyonDepth + 1e-6);
    }
    const erosional = stamps.filter((stamp) => stamp.kind === CanyonKind.erosional);
    const starts = [...new Set(erosional.map((stamp) => stamp.canyonId))]
      .map((id) => erosional.find((stamp) => stamp.canyonId === id && stamp.s0 === 0))
      .filter((stamp): stamp is CanyonSegment => stamp !== undefined);
    expect(starts.length).toBeGreaterThan(0);
    const suitable = starts.filter((stamp) => {
      const sample = bare.sample(stamp.a);
      return (
        sample.moisture < 0.64 ||
        sample.seaRelativeHeight > 420 ||
        sample.boundary === BoundaryKind.rift
      );
    });
    expect(suitable.length).toBeGreaterThan(starts.length * 0.5);
  });

  it("cuts the sampled ground, exposes stratified rock, and stays above the floor", () => {
    const stamp = segments().find(
      (segment) => segment.kind === CanyonKind.erosional && segment.s0 < 0.5 && segment.s1 > 0.5,
    );
    expect(stamp).toBeDefined();
    if (!stamp) return;
    const mid = stamp.direction;
    const carved = planet.sample(mid);
    const original = bare.sample(mid);
    expect(carved.height).toBeLessThan(original.height - 30);
    expect(carved.height).toBeGreaterThanOrEqual(canyonMinFloor(params) - 1e-6);
    expect(carved.height).toBeGreaterThanOrEqual(original.height - params.canyonDepth - 1e-3);
    expect(carved.materialId).toBe(MATERIAL_STRATIFIED);
    expect(MATERIAL_STRATIFIED).toBe(5);
    expect(carved.biomeId).toBe(biomeIndex("bare_rock"));
    expect(carved.featureMask).toBeGreaterThan(0.25);
    const { east } = sideFrame(mid);
    const half = (stamp.width * 0.5) / params.radius;
    const rim = geodesic(mid, east, half * 0.92);
    const rimSample = planet.sample(rim);
    expect(rimSample.featureMask).toBeLessThan(carved.featureMask);
    for (let i = 0; i < 12; i++) {
      const point = geodesic(mid, east, half * (i / 12));
      const sample = planet.sample(point);
      const before = bare.sample(point);
      const floor = Math.max(canyonMinFloor(params), before.height - params.canyonDepth);
      expect(sample.height).toBeGreaterThanOrEqual(floor - 1e-3);
    }
  });

  it("adds the depth slider to the relief bound and leaves count 0 unchanged", () => {
    expect(terrainRelief(params) - terrainRelief({ ...params, canyonCount: 0 })).toBe(
      params.canyonDepth,
    );
    const untouched = defaultPlanetParams();
    expect(planet.sample({ x: 1, y: 0, z: 0 }).height).not.toBe(
      createPlanet(untouched).sample({ x: 1, y: 0, z: 0 }).height,
    );
  });

  it("answers spatial queries inside the chunk budget", () => {
    const origin = segments()[0]?.direction ?? { x: 1, y: 0, z: 0 };
    const started = performance.now();
    for (let i = 0; i < 240; i++) {
      const angle = (i / 240) * Math.PI * 2;
      index.query({ x: Math.cos(angle), y: Math.sin(angle) * 0.2, z: Math.sin(angle) }, 0.12);
    }
    expect(performance.now() - started).toBeLessThan(80);
    const found = index.query(origin, 0.08);
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThan(index.stamps.length);
    for (const stamp of found) {
      expect(angularDistance(origin, stamp.direction)).toBeLessThanOrEqual(
        0.08 + stamp.influence + 1e-4,
      );
    }
    const far = scale(origin, -1);
    const distant = index.query(far, 0);
    for (const stamp of distant) {
      expect(angularDistance(far, stamp.direction)).toBeLessThanOrEqual(stamp.influence + 1e-4);
    }
  });
});

function sideFrame(origin: Vec3): { east: Vec3 } {
  const axis = Math.abs(origin.y) < 0.85 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const east = normalize({
    x: axis.y * origin.z - axis.z * origin.y,
    y: axis.z * origin.x - axis.x * origin.z,
    z: axis.x * origin.y - axis.y * origin.x,
  });
  return { east };
}

function geodesic(origin: Vec3, tangent: Vec3, angle: number): Vec3 {
  const radial = tangent.x * origin.x + tangent.y * origin.y + tangent.z * origin.z;
  const flat = {
    x: tangent.x - origin.x * radial,
    y: tangent.y - origin.y * radial,
    z: tangent.z - origin.z * radial,
  };
  const len = Math.hypot(flat.x, flat.y, flat.z);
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

describe("canyons in chunks", () => {
  const params = canyonParams();

  it("matches across a shared edge and a full-detail sample", () => {
    const planet = createPlanet(params);
    const stamp = canyonLayer.generate(params).stamps[0];
    expect(stamp).toBeDefined();
    if (!stamp) return;
    const request = tileFor(stamp.direction, 6);
    const tiles = 2 ** request.lod;
    const left = request.x >= tiles - 1 ? { ...request, x: request.x - 1 } : request;
    const right = { ...left, x: left.x + 1 };
    const chunkA = planet.buildChunk(left);
    const chunkB = planet.buildChunk(right);
    for (let j = 0; j < CHUNK_GRID_SIZE; j++) {
      const edgeA = j * CHUNK_GRID_SIZE + (CHUNK_GRID_SIZE - 1);
      const edgeB = j * CHUNK_GRID_SIZE;
      expect(chunkA.height[edgeA]).toBeCloseTo(chunkB.height[edgeB] ?? 0, 3);
      const direction = chunkVertexDirection(left, edgeA);
      expect(chunkA.height[edgeA]).toBeCloseTo(planet.sample(direction).height, 3);
    }
    let sawCut = false;
    for (let index = 0; index < CHUNK_GRID_SIZE * CHUNK_GRID_SIZE; index += 5) {
      const direction = chunkVertexDirection(left, index);
      expect(chunkA.height[index]).toBeCloseTo(planet.sample(direction).height, 3);
      if ((chunkA.featureMask[index] ?? 0) > 0.2) sawCut = true;
    }
    expect(sawCut).toBe(true);
  });

  it("only keeps segments that can reach the chunk", () => {
    const stamp = canyonLayer.generate(params).stamps[0];
    expect(stamp).toBeDefined();
    if (!stamp) return;
    const request = tileFor(stamp.direction, 5);
    const center = chunkVertexDirection(
      request,
      ((CHUNK_GRID_SIZE - 1) / 2) * CHUNK_GRID_SIZE + (CHUNK_GRID_SIZE - 1) / 2,
    );
    const corner = chunkVertexDirection(request, 0);
    const radius = angularDistance(center, corner);
    const edge =
      params.radius *
      angularDistance(
        chunkVertexDirection(request, 0),
        chunkVertexDirection(request, CHUNK_GRID_SIZE - 1),
      );
    const prepared = prepareChunkFeatures(params, center, radius, edge / (CHUNK_GRID_SIZE - 1));
    const nearby = prepared.get("canyons") ?? [];
    const all = canyonLayer.generate(params).stamps;
    expect(nearby.length).toBeGreaterThan(0);
    expect(nearby.length).toBeLessThan(all.length);
    for (const segment of nearby) {
      expect(angularDistance(center, segment.direction)).toBeLessThanOrEqual(
        radius + segment.influence + 1e-4,
      );
    }
  });

  it("stays near the cost of the same chunk with canyons disabled", () => {
    const withCanyons = createPlanet(params);
    const without = createPlanet({ ...params, canyonCount: 0 });
    const requests: ChunkRequest[] = [
      { face: 0, lod: 0, x: 0, y: 0 },
      { face: 3, lod: 4, x: 2, y: 5 },
      { face: 5, lod: 7, x: 20, y: 40 },
    ];
    for (const request of requests) {
      withCanyons.buildChunk(request);
      without.buildChunk(request);
    }
    const time = (planet: Planet) => {
      const started = performance.now();
      for (const request of requests) planet.buildChunk(request);
      return performance.now() - started;
    };
    const active = time(withCanyons);
    const quiet = time(without);
    expect(active).toBeLessThan(Math.max(quiet * 3, quiet + 40));
  });
});
