import { describe, expect, it } from "vitest";
import { CHUNK_GRID_SIZE, chunkPatch, chunkVertexDirection } from "../chunk";
import type { ChunkRequest } from "../chunk";
import { cubeFaceIndex, cubeFacePoint, spherifyCube } from "../cubeSphere";
import { createPlanet, defaultPlanetParams } from "../index";
import { MATERIAL_BASALT, MATERIAL_LAVA, materialPaletteRgba } from "../data/materials";
import type { PlanetParams } from "../params";
import { sampleDirection } from "../sample";
import { createGlobalBake } from "../tectonics/bake";
import { terrainRelief } from "../tectonics/fields";
import {
  BoundaryKind,
  CrustKind,
  assignPlate,
  classifyBoundary,
  createPlateModel,
  findNeighborhood,
  plateVelocity,
  warpDirection,
} from "../tectonics/plates";
import type { PlateModel } from "../tectonics/plates";
import type { Vec3 } from "../noise/domainWarp";
import { angularDistance } from "../vec3";
import { prepareChunkFeatures } from "./compose";
import { createSphereHash } from "./sphereHash";
import {
  MAX_VOLCANO_COUNT,
  VOLCANO_ACTIVE,
  VOLCANO_ARC_END,
  VOLCANO_ARC_START,
  VolcanoKind,
  VolcanoShape,
  applyVolcanoList,
  lavaAlongProfile,
  lavaChannelProfile,
  volcanoActivity,
  volcanoLayer,
  volcanoLodFade,
  volcanoProfile,
  volcanoStamp,
  type Volcano,
} from "./volcanoes";

function withParams(patch: Partial<PlanetParams>): PlanetParams {
  return { ...defaultPlanetParams(), ...patch };
}

function volcanoParams(patch: Partial<PlanetParams> = {}): PlanetParams {
  return withParams({
    seed: 5,
    volcanoDensity: 1,
    volcanicActivity: 1,
    volcanoMaxHeight: 4_500,
    calderaChance: 0.35,
    lavaFlowLength: 14_000,
    hotspotCount: 5,
    ...patch,
  });
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function classifySite(model: PlateModel, direction: Vec3) {
  const warped = { x: 0, y: 0, z: 0 };
  const len = Math.hypot(direction.x, direction.y, direction.z);
  const point = { x: direction.x / len, y: direction.y / len, z: direction.z / len };
  warpDirection(model.warpSeed, point, model.warpAmount, warped);
  const neighborhood = findNeighborhood(model.plates, warped.x, warped.y, warped.z, {
    index: 0,
    other: 0,
    distance: 0,
  });
  const owner = model.plates[neighborhood.index];
  const other = model.plates[neighborhood.other];
  if (!owner || !other) throw new Error("plate model is empty");
  return {
    owner,
    other,
    distance: neighborhood.distance,
    boundary: classifyBoundary(owner, other, warped),
  };
}

function tangentAlign(from: Vec3, to: Vec3, velocity: Vec3): number {
  const along = to.x * from.x + to.y * from.y + to.z * from.z;
  const tx = to.x - from.x * along;
  const ty = to.y - from.y * along;
  const tz = to.z - from.z * along;
  const tLen = Math.hypot(tx, ty, tz);
  const vLen = Math.hypot(velocity.x, velocity.y, velocity.z);
  if (!(tLen > 0) || !(vLen > 0)) return 1;
  return (tx * velocity.x + ty * velocity.y + tz * velocity.z) / (tLen * vLen);
}

function poleCone(patch: Partial<Volcano> = {}): Volcano {
  return volcanoStamp({
    id: 0,
    direction: { x: 0, y: 1, z: 0 },
    age: 0.05,
    kind: VolcanoKind.arc,
    shape: VolcanoShape.strato,
    height: 2_000,
    baseMeters: 6_000,
    lip: 0.28,
    floor: 0.3,
    steep: 2.35,
    hotspotId: -1,
    chainIndex: 0,
    flows: [],
    planetRadius: 50_000,
    ...patch,
  });
}

describe("volcano shapes", () => {
  it("keeps the cone and the lava channel continuous", () => {
    for (const steep of [2.35, 0.72]) {
      for (const lip of [0, 0.3]) {
        const floor = lip === 0 ? 1 : 0.32;
        const steps = 500;
        const samples: number[] = [];
        for (let i = 0; i <= steps; i++) {
          samples.push(volcanoProfile((i / steps) * 1.15, lip, floor, steep));
        }
        let worst = 0;
        for (let i = 1; i < samples.length; i++) {
          worst = Math.max(worst, Math.abs((samples[i] ?? 0) - (samples[i - 1] ?? 0)));
        }
        expect(worst).toBeLessThan(0.08);
        expect(volcanoProfile(1, lip, floor, steep)).toBe(0);
        expect(volcanoProfile(1.2, lip, floor, steep)).toBe(0);
        if (lip === 0) {
          expect(volcanoProfile(0, lip, floor, steep)).toBeCloseTo(1, 6);
        } else {
          expect(volcanoProfile(0, lip, floor, steep)).toBeCloseTo(floor, 6);
          expect(volcanoProfile(lip, lip, floor, steep)).toBeCloseTo(1, 5);
          expect(
            Math.abs(
              volcanoProfile(lip - 1e-4, lip, floor, steep) -
                volcanoProfile(lip + 1e-4, lip, floor, steep),
            ),
          ).toBeLessThan(0.002);
        }
      }
    }
    expect(volcanoProfile(0.5, 0, 1, 0.72)).toBeGreaterThan(volcanoProfile(0.5, 0, 1, 2.35) + 0.25);

    const channel: number[] = [];
    for (let i = 0; i <= 200; i++) channel.push(lavaChannelProfile(i / 200));
    let channelStep = 0;
    for (let i = 1; i < channel.length; i++) {
      channelStep = Math.max(channelStep, Math.abs((channel[i] ?? 0) - (channel[i - 1] ?? 0)));
    }
    expect(channelStep).toBeLessThan(0.08);
    expect(lavaChannelProfile(0)).toBeCloseTo(0.42, 5);
    expect(lavaChannelProfile(0.38)).toBeGreaterThan(0.95);
    expect(lavaChannelProfile(1)).toBe(0);
    expect(lavaAlongProfile(0)).toBeCloseTo(1, 5);
    expect(lavaAlongProfile(1)).toBe(0);
  });

  it("adds a smooth cone and a downslope channel without a step", () => {
    const radius = 50_000;
    const cone = poleCone();
    const context = { params: volcanoParams({ radius }), baseHeight: 1_000 };
    const center = cone.direction;
    expect(applyVolcanoList(center, 1_000, [cone], context)).toBeCloseTo(
      1_000 + cone.height * cone.floor,
      4,
    );
    const outside = { x: 1, y: 0, z: 0 };
    expect(applyVolcanoList(outside, 1_000, [cone], context)).toBe(1_000);
    const samples: number[] = [];
    const span = cone.baseAngle * 1.25;
    for (let i = 0; i <= 180; i++) {
      const angle = -span + (2 * span * i) / 180;
      samples.push(
        applyVolcanoList({ x: Math.sin(angle), y: Math.cos(angle), z: 0 }, 1_000, [cone], context),
      );
    }
    let worst = 0;
    for (let i = 1; i < samples.length; i++) {
      worst = Math.max(worst, Math.abs((samples[i] ?? 0) - (samples[i - 1] ?? 0)));
    }
    expect(worst).toBeLessThan(cone.height * 0.08);

    const points: Vec3[] = [];
    for (let i = 0; i < 6; i++) {
      const angle = cone.baseAngle * 0.85 + i * 0.012;
      points.push({ x: Math.sin(angle), y: Math.cos(angle), z: 0 });
    }
    const flowing = volcanoStamp({
      ...cone,
      age: 0.02,
      lip: 0,
      floor: 1,
      flows: [{ points, width: 0.008, thickness: 120 }],
      planetRadius: radius,
    });
    const onFlow = points[3] ?? center;
    const beside = { x: onFlow.x, y: onFlow.y, z: 0.03 };
    const besideLen = Math.hypot(beside.x, beside.y, beside.z);
    beside.x /= besideLen;
    beside.y /= besideLen;
    beside.z /= besideLen;
    expect(applyVolcanoList(onFlow, 1_000, [flowing], context)).toBeGreaterThan(1_020);
    expect(applyVolcanoList(beside, 1_000, [flowing], context)).toBeLessThan(
      applyVolcanoList(onFlow, 1_000, [flowing], context),
    );
    const surface = volcanoLayer.applySurface?.(
      onFlow,
      { ...context, biomeId: 4, secondaryBiomeId: 4, biomeWeight: 1, materialId: 1 },
      [flowing],
    );
    expect(surface?.materialId).toBe(MATERIAL_LAVA);
    const flank = volcanoLayer.applySurface?.(
      { x: Math.sin(cone.baseAngle * 0.45), y: Math.cos(cone.baseAngle * 0.45), z: 0 },
      { ...context, biomeId: 4, secondaryBiomeId: 4, biomeWeight: 1, materialId: 1 },
      [cone],
    );
    expect(flank?.materialId).toBe(MATERIAL_BASALT);
  });

  it("fades cones the grid cannot show and keeps the fade smooth", () => {
    const cone = poleCone({ lip: 0, floor: 1, age: 0 });
    const context = { params: volcanoParams(), baseHeight: 0 };
    const full = applyVolcanoList(cone.direction, 0, [cone], context);
    const hidden = applyVolcanoList(cone.direction, 0, [cone], {
      ...context,
      gridStepMeters: cone.baseMeters * 2,
    });
    expect(full).toBeCloseTo(cone.height, 4);
    expect(hidden).toBe(0);
    expect(volcanoLodFade(cone.baseMeters, undefined)).toBe(1);
    let previous = 0;
    for (
      let step = cone.baseMeters * 2;
      step >= cone.baseMeters / 8;
      step -= cone.baseMeters / 10
    ) {
      const height = applyVolcanoList(cone.direction, 0, [cone], {
        ...context,
        gridStepMeters: step,
      });
      expect(height).toBeGreaterThanOrEqual(previous - 1e-3);
      previous = height;
    }
  });

  it("splits the debug mask into extinct and erupting bands", () => {
    const context = {
      params: volcanoParams(),
      baseHeight: 0,
    };
    const extinct = poleCone({ age: 0.95, lip: 0, floor: 1, height: 400 });
    const erupting = poleCone({ age: 0.02, lip: 0.3, floor: 0.25 });
    expect(volcanoActivity(extinct.age)).toBeLessThan(VOLCANO_ACTIVE);
    expect(volcanoActivity(erupting.age)).toBeGreaterThanOrEqual(VOLCANO_ACTIVE);
    expect(volcanoLayer.mask?.(extinct.direction, [extinct], context) ?? 0).toBeLessThan(0.5);
    expect(volcanoLayer.mask?.(erupting.direction, [erupting], context) ?? 0).toBeGreaterThan(0.7);
    const lake = volcanoLayer.applySurface?.(
      erupting.direction,
      { ...context, biomeId: 5, secondaryBiomeId: 5, biomeWeight: 1, materialId: 1 },
      [erupting],
    );
    expect(lake?.materialId).toBe(MATERIAL_LAVA);
  });
});

describe("volcano placement", () => {
  const params = volcanoParams();

  it("is a pure function of the planet parameters", () => {
    const first = volcanoLayer.generate(params).stamps as Volcano[];
    volcanoLayer.generate(volcanoParams({ seed: 99 }));
    const second = volcanoLayer.generate(params).stamps as Volcano[];
    expect(second.map((stamp) => stamp.direction)).toEqual(first.map((stamp) => stamp.direction));
    expect(second.map((stamp) => stamp.height)).toEqual(first.map((stamp) => stamp.height));
    expect(second.map((stamp) => stamp.age)).toEqual(first.map((stamp) => stamp.age));
    expect(second.map((stamp) => stamp.flows.map((flow) => flow.points))).toEqual(
      first.map((stamp) => stamp.flows.map((flow) => flow.points)),
    );
    const planet = createPlanet(params);
    const dir = { x: 0.2, y: 0.5, z: 0.3 };
    expect(createPlanet(params).sample(dir)).toEqual(planet.sample(dir));
    expect(createPlanet(volcanoParams({ seed: 9 })).sample(dir).height).not.toBe(
      planet.sample(dir).height,
    );
  });

  it("leaves the default planet unchanged and adds relief only when density is positive", () => {
    expect(volcanoLayer.generate(defaultPlanetParams()).stamps).toHaveLength(0);
    expect(
      createPlanet(defaultPlanetParams()).sample({ x: 0.2, y: -0.4, z: 0.5 }).featureMask,
    ).toBe(0);
    expect(
      terrainRelief(withParams({ volcanoDensity: 1, volcanoMaxHeight: 6_400 })) -
        terrainRelief(defaultPlanetParams()),
    ).toBe(6_400);
    const rgba = materialPaletteRgba();
    expect(rgba[MATERIAL_BASALT * 4 + 3]).toBe(0);
    expect(rgba[MATERIAL_LAVA * 4 + 3]).toBe(255);
  });

  it("places nothing where the plates have no arc, ridge, or hotspot", () => {
    const quiet = volcanoLayer.generate(
      volcanoParams({ continentalFraction: 1, hotspotCount: 0, plateCount: 10 }),
    );
    expect(quiet.stamps).toHaveLength(0);
    const dry = volcanoLayer.generate(volcanoParams({ volcanoDensity: 0, hotspotCount: 8 }));
    expect(dry.stamps).toHaveLength(0);
  });

  it("keeps every edifice on a subduction arc, an ocean ridge, or a hotspot trail", () => {
    const stamps = volcanoLayer.generate(params).stamps as Volcano[];
    const model = createPlateModel(params);
    const bake = createGlobalBake(params, 128);
    expect(stamps.length).toBeGreaterThan(8);
    expect(stamps.length).toBeLessThanOrEqual(MAX_VOLCANO_COUNT);
    const arcs = stamps.filter((stamp) => stamp.kind === VolcanoKind.arc);
    const ridges = stamps.filter((stamp) => stamp.kind === VolcanoKind.ridge);
    const chains = stamps.filter((stamp) => stamp.kind === VolcanoKind.hotspot);
    expect(arcs.length).toBeGreaterThan(0);
    expect(ridges.length).toBeGreaterThan(0);
    expect(chains.length).toBeGreaterThan(0);
    let bakeMisses = 0;
    for (const stamp of arcs) {
      const site = classifySite(model, stamp.direction);
      expect(site.boundary.kind).toBe(BoundaryKind.subduction);
      expect(site.boundary.aSubducts).toBe(false);
      expect(site.distance).toBeGreaterThanOrEqual(VOLCANO_ARC_START * 0.7);
      expect(site.distance).toBeLessThanOrEqual(VOLCANO_ARC_END * 1.15);
      if (bake.sample(stamp.direction).boundary !== BoundaryKind.subduction) bakeMisses += 1;
    }
    for (const stamp of ridges) {
      const site = classifySite(model, stamp.direction);
      expect(site.boundary.kind).toBe(BoundaryKind.ridge);
      expect(site.distance).toBeLessThan(0.08);
      expect(site.owner.crust).toBe(CrustKind.oceanic);
      expect(site.other.crust).toBe(CrustKind.oceanic);
      if (bake.sample(stamp.direction).boundary !== BoundaryKind.ridge) bakeMisses += 1;
    }
    expect(bakeMisses).toBeLessThan((arcs.length + ridges.length) * 0.15);
    const ocean = volcanoLayer.generate(
      volcanoParams({ continentalFraction: 0, hotspotCount: 0, plateCount: 12 }),
    ).stamps as Volcano[];
    expect(ocean.length).toBeGreaterThan(0);
    expect(
      ocean.every((stamp) => stamp.kind === VolcanoKind.arc || stamp.kind === VolcanoKind.ridge),
    ).toBe(true);
    expect(ocean.some((stamp) => stamp.kind === VolcanoKind.ridge)).toBe(true);
    const noPlumes = volcanoLayer.generate(volcanoParams({ hotspotCount: 0 })).stamps as Volcano[];
    expect(noPlumes.every((stamp) => stamp.kind !== VolcanoKind.hotspot)).toBe(true);
  });

  it("ages hotspot chains away from the plume and wears the old ones down", () => {
    const stamps = volcanoLayer.generate(params).stamps as Volcano[];
    const model = createPlateModel(params);
    const groups = new Map<number, Volcano[]>();
    for (const stamp of stamps) {
      if (stamp.kind !== VolcanoKind.hotspot) continue;
      const list = groups.get(stamp.hotspotId) ?? [];
      list.push(stamp);
      groups.set(stamp.hotspotId, list);
    }
    expect(groups.size).toBeGreaterThan(0);
    let trailed = 0;
    for (const [hotspotId, group] of groups) {
      const hotspot = model.hotspots.find((entry) => entry.id === hotspotId);
      if (!hotspot) throw new Error(`missing hotspot ${hotspotId}`);
      const plate = assignPlate(model.plates, hotspot.site, model.warpSeed, model.warpAmount);
      const velocity = plateVelocity(plate, hotspot.site);
      const ordered = [...group].sort((a, b) => a.chainIndex - b.chainIndex);
      for (let i = 1; i < ordered.length; i++) {
        const previous = ordered[i - 1];
        const current = ordered[i];
        if (!previous || !current) continue;
        expect(current.age).toBeGreaterThanOrEqual(previous.age - 1e-9);
        expect(angularDistance(current.direction, hotspot.site)).toBeGreaterThan(
          angularDistance(previous.direction, hotspot.site) - 1e-6,
        );
      }
      const head = ordered[0];
      const tail = ordered[ordered.length - 1];
      if (!head || !tail) continue;
      expect(angularDistance(head.direction, hotspot.site)).toBeLessThan(1e-6);
      expect(bakeHot(model, head.direction)).toBeGreaterThan(0.5);
      if (tail.chainIndex > 0) {
        trailed += 1;
        expect(tail.age).toBeGreaterThan(head.age + 0.4);
        expect(tail.height).toBeLessThan(head.height * 0.55);
        expect(tail.flows).toHaveLength(0);
        expect(tangentAlign(hotspot.site, tail.direction, velocity)).toBeGreaterThan(0.98);
      }
    }
    expect(trailed).toBeGreaterThan(0);
  });

  it("mixes steep and broad cones, calderas, and lava only on the erupting ones", () => {
    const stamps = volcanoLayer.generate(params).stamps as Volcano[];
    expect(stamps.some((stamp) => stamp.shape === VolcanoShape.strato)).toBe(true);
    expect(stamps.some((stamp) => stamp.shape === VolcanoShape.shield)).toBe(true);
    expect(stamps.some((stamp) => stamp.activity >= VOLCANO_ACTIVE)).toBe(true);
    expect(stamps.some((stamp) => stamp.activity < 0.2)).toBe(true);
    expect(stamps.some((stamp) => stamp.lip > 0.2)).toBe(true);
    expect(stamps.some((stamp) => stamp.lip < 0.08)).toBe(true);
    expect(stamps.some((stamp) => stamp.flows.length > 0)).toBe(true);
    for (const stamp of stamps) {
      if (stamp.flows.length > 0) expect(stamp.activity).toBeGreaterThanOrEqual(VOLCANO_ACTIVE);
      if (stamp.activity < 0.2) expect(stamp.flows).toHaveLength(0);
    }
    const dormant = volcanoLayer.generate(volcanoParams({ volcanicActivity: 0 }))
      .stamps as Volcano[];
    const lively = volcanoLayer.generate(volcanoParams({ volcanicActivity: 2 }))
      .stamps as Volcano[];
    expect(mean(dormant.map((stamp) => stamp.age))).toBeGreaterThan(
      mean(lively.map((stamp) => stamp.age)) + 0.15,
    );
    const sealed = volcanoLayer.generate(volcanoParams({ calderaChance: 0 })).stamps as Volcano[];
    expect(sealed.every((stamp) => stamp.lip < 0.16)).toBe(true);
    const open = volcanoLayer.generate(volcanoParams({ calderaChance: 1 })).stamps as Volcano[];
    const young = open.filter((stamp) => stamp.age < 0.12);
    expect(young.length).toBeGreaterThan(0);
    expect(young.every((stamp) => stamp.lip > 0.18)).toBe(true);
  });

  it("raises the sampled ground on a cone and paints fresh lava on a flow", () => {
    const stamps = volcanoLayer.generate(params).stamps as Volcano[];
    const isolated = stamps.find((stamp) => stamp.kind === VolcanoKind.arc) ?? stamps[0];
    expect(isolated).toBeDefined();
    if (!isolated) return;
    const bare = createPlanet({ ...params, volcanoDensity: 0 });
    const planet = createPlanet(params);
    const added = applyVolcanoList(isolated.direction, 0, stamps, { params, baseHeight: 0 });
    const delta = planet.sample(isolated.direction).height - bare.sample(isolated.direction).height;
    expect(Math.abs(delta - added)).toBeLessThan(1.5);
    expect(delta).toBeGreaterThan(80);
    const flowing = stamps.find((stamp) => stamp.flows.some((flow) => flow.points.length > 3));
    expect(flowing).toBeDefined();
    if (!flowing) return;
    const flow = flowing.flows[0];
    if (!flow) return;
    let lava = false;
    let raised = false;
    for (const point of flow.points) {
      const sample = planet.sample(point);
      if (sample.materialId === MATERIAL_LAVA) lava = true;
      if (sample.height > bare.sample(point).height + 15) raised = true;
    }
    expect(lava).toBe(true);
    expect(raised).toBe(true);
  });

  it("answers spatial queries inside the chunk budget", () => {
    const index = volcanoLayer.generate(params);
    const origin = { x: 1, y: 0, z: 0 };
    const started = performance.now();
    for (let i = 0; i < 240; i++) {
      const angle = (i / 240) * Math.PI * 2;
      index.query({ x: Math.cos(angle), y: Math.sin(angle) * 0.2, z: Math.sin(angle) }, 0.12);
    }
    expect(performance.now() - started).toBeLessThan(80);
    const found = index.query(origin, 0.2);
    for (const stamp of found) {
      expect(angularDistance(origin, stamp.direction)).toBeLessThanOrEqual(
        0.2 + stamp.influence + 1e-4,
      );
    }
    const cone = poleCone({
      flows: [
        {
          points: [
            { x: 0.2, y: 0.98, z: 0 },
            { x: 0.55, y: 0.83, z: 0 },
          ],
          width: 0.02,
          thickness: 40,
        },
      ],
    });
    const hash = createSphereHash([cone]);
    const far = { x: 0.55, y: 0.83, z: 0 };
    const farLen = Math.hypot(far.x, far.y, far.z);
    far.x /= farLen;
    far.y /= farLen;
    expect(hash.query(far, 0).some((stamp) => stamp.id === cone.id)).toBe(true);
    expect(hash.query({ x: -1, y: 0, z: 0 }, 0).some((stamp) => stamp.id === cone.id)).toBe(false);
  });
});

function bakeHot(model: PlateModel, direction: Vec3): number {
  let best = 0;
  for (const hotspot of model.hotspots) {
    const distance = angularDistance(direction, hotspot.site);
    if (distance >= hotspot.radius) continue;
    const t = 1 - distance / hotspot.radius;
    best = Math.max(best, t * t * (3 - 2 * t));
  }
  return best;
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

describe("volcanoes in chunks", () => {
  const params = volcanoParams({ seed: 4 });

  it("matches a full-detail sample once the grid can resolve the cones", () => {
    const planet = createPlanet(params);
    const stamp = volcanoLayer.generate(params).stamps[0];
    expect(stamp).toBeDefined();
    if (!stamp) return;
    const request = tileFor(stamp.direction, 8);
    const chunk = planet.buildChunk(request);
    let sawCone = false;
    for (let index = 0; index < CHUNK_GRID_SIZE * CHUNK_GRID_SIZE; index += 7) {
      const direction = chunkVertexDirection(request, index);
      expect(chunk.height[index]).toBeCloseTo(planet.sample(direction).height, 2);
      if (angularDistance(direction, stamp.direction) < (stamp as Volcano).baseAngle) {
        sawCone = true;
      }
    }
    expect(sawCone).toBe(true);
  });

  it("uses the chunk grid step, so a coarse patch is not the full-detail field", () => {
    const planet = createPlanet(params);
    const request: ChunkRequest = { face: 0, lod: 1, x: 0, y: 1 };
    const chunk = planet.buildChunk(request);
    const { u0, u1, v0, v1 } = chunkPatch(request);
    const edge =
      planet.params.radius *
      angularDistance(
        spherifyCube(cubeFacePoint(request.face, u0, (v0 + v1) / 2)),
        spherifyCube(cubeFacePoint(request.face, u1, (v0 + v1) / 2)),
      );
    const gridStep = edge / (CHUNK_GRID_SIZE - 1);
    let worst = 0;
    for (let index = 0; index < CHUNK_GRID_SIZE * CHUNK_GRID_SIZE; index += 9) {
      const direction = chunkVertexDirection(request, index);
      const detail = sampleDirection(params, direction, planet.bake, {
        gridStepMeters: gridStep,
      }).height;
      worst = Math.max(worst, Math.abs((chunk.height[index] ?? 0) - detail));
    }
    expect(worst).toBeLessThan(0.05);
  });

  it("only keeps stamps that can reach the chunk", () => {
    const request = tileFor(
      (volcanoLayer.generate(params).stamps[0] ?? { direction: { x: 1, y: 0, z: 0 } }).direction,
      5,
    );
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
    const nearby = prepared.get("volcanoes") ?? [];
    const all = volcanoLayer.generate(params).stamps;
    expect(nearby.length).toBeGreaterThan(0);
    expect(nearby.length).toBeLessThan(all.length);
    for (const stamp of nearby) {
      expect(angularDistance(center, stamp.direction)).toBeLessThanOrEqual(
        radius + stamp.influence + 1e-4,
      );
    }
  });

  it("stays near the cost of the same chunk with volcanoes disabled", () => {
    const bare = { ...params, volcanoDensity: 0 };
    const requests: ChunkRequest[] = [
      { face: 0, lod: 0, x: 0, y: 0 },
      { face: 3, lod: 4, x: 2, y: 5 },
      { face: 5, lod: 7, x: 20, y: 40 },
    ];
    const withVolcanoes = createPlanet(params);
    const without = createPlanet(bare);
    for (const request of requests) {
      withVolcanoes.buildChunk(request);
      without.buildChunk(request);
    }
    const time = (planet: { buildChunk: (request: ChunkRequest) => void }) => {
      const started = performance.now();
      for (const request of requests) planet.buildChunk(request);
      return performance.now() - started;
    };
    const active = time(withVolcanoes);
    const quiet = time(without);
    expect(active).toBeLessThan(Math.max(quiet * 3, quiet + 40));
  });
});
