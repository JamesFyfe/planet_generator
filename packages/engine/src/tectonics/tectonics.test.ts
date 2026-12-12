import { describe, expect, it } from "vitest";
import { BAKE_RESOLUTION } from "../bake/cubemap";
import { cubeFacePoint, spherifyCube } from "../cubeSphere";
import {
  adoptGlobalBake,
  createGlobalBake,
  createPlanet,
  defaultPlanetParams,
  serializeGlobalBake,
  type PlanetParams,
} from "../index";
import type { Vec3 } from "../noise/domainWarp";
import { tectonicFieldSource } from "./fields";
import {
  BoundaryKind,
  CrustKind,
  assignPlate,
  classifyBoundary,
  createPlateModel,
  findNeighborhood,
  hotspotInfluence,
  hotspotsWithin,
  warpDirection,
} from "./plates";
import type { Plate } from "./plates";

function withParams(patch: Partial<PlanetParams>): PlanetParams {
  return { ...defaultPlanetParams(), ...patch };
}

function plate(patch: Partial<Plate> & Pick<Plate, "id" | "site">): Plate {
  return {
    crust: CrustKind.continental,
    pole: { x: 0, y: 1, z: 0 },
    rate: 1,
    ...patch,
  };
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sphereSamples(count: number): Vec3[] {
  const dirs: Vec3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - ((i + 0.5) / count) * 2;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    dirs.push({ x: ring * Math.cos(theta), y, z: ring * Math.sin(theta) });
  }
  return dirs;
}

describe("plates", () => {
  it("assigns every sample to exactly one nearest plate", () => {
    const model = createPlateModel(defaultPlanetParams());
    expect(new Set(model.plates.map((entry) => entry.id)).size).toBe(model.plates.length);
    const owners = new Set<number>();
    for (const dir of sphereSamples(256)) {
      const warped = { x: 0, y: 0, z: 0 };
      warpDirection(model.warpSeed, dir, model.warpAmount, warped);
      const owner = assignPlate(model.plates, dir, model.warpSeed, model.warpAmount);
      owners.add(owner.id);
      let best = Number.POSITIVE_INFINITY;
      let bestId = Number.POSITIVE_INFINITY;
      for (const entry of model.plates) {
        const dx = warped.x - entry.site.x;
        const dy = warped.y - entry.site.y;
        const dz = warped.z - entry.site.z;
        const dist = dx * dx + dy * dy + dz * dz;
        if (dist < best || (dist === best && entry.id < bestId)) {
          best = dist;
          bestId = entry.id;
        }
      }
      expect(owner.id).toBe(bestId);
      expect(model.plates.filter((entry) => entry.id === owner.id)).toHaveLength(1);
    }
    expect(owners.size).toBeGreaterThan(1);
  });

  it("breaks equidistant ties toward the lower plate id", () => {
    const high = plate({ id: 5, site: { x: 1, y: 0, z: 0 } });
    const low = plate({ id: 1, site: { x: -1, y: 0, z: 0 } });
    const mid = { x: 0, y: 0, z: 1 };
    expect(assignPlate([high, low], mid, 1, 0).id).toBe(1);
    expect(assignPlate([low, high], { x: 0.8, y: 0.1, z: 0 }, 1, 0).id).toBe(5);
    const hit = findNeighborhood([high, low], 0, 0, 1, { index: 0, other: 0, distance: 0 });
    expect(hit.distance).toBeCloseTo(0, 6);
  });

  it("classifies a plate pair the same way in either order", () => {
    const point = { x: 0, y: 0, z: 1 };
    const divergentA = plate({
      id: 0,
      site: { x: 1, y: 0, z: 0 },
      rate: 1,
      crust: CrustKind.continental,
    });
    const divergentB = plate({
      id: 1,
      site: { x: -1, y: 0, z: 0 },
      rate: -1,
      crust: CrustKind.continental,
    });
    const opening = classifyBoundary(divergentA, divergentB, point);
    const openingSwap = classifyBoundary(divergentB, divergentA, point);
    expect(opening.kind).toBe(BoundaryKind.rift);
    expect(openingSwap.kind).toBe(opening.kind);
    expect(openingSwap.strength).toBeCloseTo(opening.strength, 8);

    const collisionA = plate({ ...divergentA, rate: -1 });
    const collisionB = plate({ ...divergentB, rate: 1 });
    const collision = classifyBoundary(collisionA, collisionB, point);
    const collisionSwap = classifyBoundary(collisionB, collisionA, point);
    expect(collision.kind).toBe(BoundaryKind.collision);
    expect(collisionSwap.kind).toBe(collision.kind);
    expect(collisionSwap.strength).toBeCloseTo(collision.strength, 8);
    expect(collision.strength).toBeGreaterThan(0.5);

    const ocean = plate({
      id: 0,
      site: { x: 1, y: 0, z: 0 },
      rate: -1,
      crust: CrustKind.oceanic,
    });
    const continent = plate({
      id: 1,
      site: { x: -1, y: 0, z: 0 },
      rate: 1,
      crust: CrustKind.continental,
    });
    const subduction = classifyBoundary(ocean, continent, point);
    const subductionSwap = classifyBoundary(continent, ocean, point);
    expect(subduction.kind).toBe(BoundaryKind.subduction);
    expect(subductionSwap.kind).toBe(subduction.kind);
    expect(subductionSwap.strength).toBeCloseTo(subduction.strength, 8);
    expect(subduction.aSubducts).toBe(true);
    expect(subductionSwap.aSubducts).toBe(false);

    const shearA = plate({
      id: 0,
      site: { x: 1, y: 0, z: 0 },
      pole: { x: 1, y: 0, z: 0 },
      rate: 1,
    });
    const shearB = plate({
      id: 1,
      site: { x: -1, y: 0, z: 0 },
      pole: { x: 1, y: 0, z: 0 },
      rate: -1,
      crust: CrustKind.oceanic,
    });
    const transform = classifyBoundary(shearA, shearB, point);
    const transformSwap = classifyBoundary(shearB, shearA, point);
    expect(transform.kind).toBe(BoundaryKind.transform);
    expect(transformSwap.kind).toBe(transform.kind);
    expect(transform.strength).toBe(0);
    expect(transformSwap.strength).toBe(0);
  });

  it("steers grown continents into a collision with their parent", () => {
    for (const seed of [1, 7, 42]) {
      const model = createPlateModel(withParams({ seed }));
      const continents = model.plates.filter((entry) => entry.crust === CrustKind.continental);
      expect(continents).toHaveLength(4);
      let strong = 0;
      for (let i = 0; i < continents.length; i++) {
        for (let j = i + 1; j < continents.length; j++) {
          const a = continents[i];
          const b = continents[j];
          if (!a || !b) continue;
          const boundary = classifyBoundary(a, b, {
            x: a.site.x + b.site.x,
            y: a.site.y + b.site.y,
            z: a.site.z + b.site.z,
          });
          if (boundary.kind === BoundaryKind.collision && boundary.strength > 0.8) strong += 1;
        }
      }
      expect(strong).toBeGreaterThan(0);
    }
  });

  it("keeps hotspot kernels on the seeded points", () => {
    const model = createPlateModel(defaultPlanetParams());
    expect(model.hotspots).toHaveLength(defaultPlanetParams().hotspotCount);
    const hotspot = model.hotspots[0];
    if (!hotspot) throw new Error("expected a hotspot");
    expect(
      hotspotInfluence(model.hotspots, hotspot.site.x, hotspot.site.y, hotspot.site.z),
    ).toBeCloseTo(1, 5);
    expect(hotspotsWithin(model.hotspots, hotspot.site, 0.01).map((entry) => entry.id)).toContain(
      hotspot.id,
    );
    const antipode = { x: -hotspot.site.x, y: -hotspot.site.y, z: -hotspot.site.z };
    expect(
      hotspotsWithin(model.hotspots, antipode, 0.05).some((entry) => entry.id === hotspot.id),
    ).toBe(false);
  });
});

describe("global bake", () => {
  it("is deterministic and does not depend on call order", () => {
    const params = withParams({ seed: 3 });
    const first = createGlobalBake(params, 24);
    createGlobalBake(withParams({ seed: 9 }), 16);
    const second = createGlobalBake(params, 24);
    expect(second.plates).toEqual(first.plates);
    expect(second.hotspots).toEqual(first.hotspots);
    for (const dir of sphereSamples(16)) {
      expect(second.sample(dir)).toEqual(first.sample(dir));
    }
  });

  it("uses the production resolution and round-trips through a payload", () => {
    expect(BAKE_RESOLUTION).toBe(512);
    const params = defaultPlanetParams();
    const bake = createGlobalBake(params);
    expect(bake.resolution).toBe(512);
    const payload = serializeGlobalBake(bake);
    const cloned = {
      ...payload,
      channels: payload.channels.map((channel) => ({
        ...channel,
        data: new Float32Array(channel.data),
      })),
    };
    const adopted = adoptGlobalBake(params, cloned);
    const dir = { x: 0.2, y: -0.4, z: 0.5 };
    expect(adopted.sample(dir)).toEqual(bake.sample(dir));
    expect(createPlanet(params).bake.resolution).toBe(512);
  });

  it("keeps bilinear height continuous across a cube edge", () => {
    const bake = createGlobalBake(withParams({ seed: 4 }), 64);
    const deltas = [-0.4, 0.1, 0.55];
    for (const t of deltas) {
      const point = { x: 1, y: 1, z: t };
      const left = spherifyCube({ x: point.x - 1e-4, y: point.y, z: point.z });
      const right = spherifyCube({ x: point.x, y: point.y - 1e-4, z: point.z });
      expect(Math.abs(bake.sample(left).height - bake.sample(right).height)).toBeLessThan(80);
    }
  });

  it("puts the strongest uplift on continent-continent collisions", () => {
    const params = defaultPlanetParams();
    const bake = createGlobalBake(params, 48);
    const collision: number[] = [];
    const transform: number[] = [];
    let trench = 0;
    for (let face = 0; face < 6; face++) {
      for (let j = 0; j < 24; j++) {
        for (let i = 0; i < 24; i++) {
          const u = -1 + (2 * i) / 23;
          const v = -1 + (2 * j) / 23;
          const sample = bake.sample(spherifyCube(cubeFacePoint(face, u, v)));
          if (sample.boundaryDistance > 0.08) continue;
          if (sample.boundary === BoundaryKind.collision) collision.push(sample.uplift);
          if (sample.boundary === BoundaryKind.transform) transform.push(sample.uplift);
          if (sample.boundary === BoundaryKind.subduction) trench = Math.min(trench, sample.uplift);
        }
      }
    }
    expect(collision.length).toBeGreaterThan(0);
    const hi = Math.max(...collision);
    const lo = Math.min(...collision);
    // Peaks stay on the mountain-height scale, and the belt is not one wall:
    // passes and valleys sit well below the highest crest.
    expect(hi).toBeGreaterThan(40);
    expect(hi).toBeLessThan(params.mountainHeight * params.tectonicActivity + 1);
    expect(hi - lo).toBeGreaterThan(hi * 0.45);
    expect(lo).toBeLessThan(hi * 0.45);
    expect(mean(collision)).toBeGreaterThan(mean(transform) + 15);
    expect(trench).toBeLessThan(0);
  });

  it("gives different seeds different plate layouts", () => {
    const first = createPlateModel(defaultPlanetParams());
    const second = createPlateModel(withParams({ seed: 2 }));
    let differ = 0;
    const dirs = sphereSamples(64);
    for (const dir of dirs) {
      const a = assignPlate(first.plates, dir, first.warpSeed, first.warpAmount).id;
      const b = assignPlate(second.plates, dir, second.warpSeed, second.warpAmount).id;
      if (a !== b) differ += 1;
    }
    expect(differ).toBeGreaterThan(dirs.length * 0.2);
  });

  it("adds the bake shelf under the detail noise", () => {
    const params = defaultPlanetParams();
    const planet = createPlanet(params);
    const dir = { x: 0.3, y: 0.5, z: -0.2 };
    const quiet = createPlanet(withParams({ amplitude: 0 })).sample(dir);
    const baked = planet.bake.sample(dir);
    expect(quiet.height).toBeCloseTo(baked.height, 3);
    expect(quiet.plateId).toBe(baked.plateId);
    expect(quiet.uplift).toBeCloseTo(baked.uplift, 3);
    const full = planet.sample(dir);
    expect(full.height).toBeCloseTo(quiet.height + (full.height - quiet.height), 6);
    expect(full.plateId).toBe(quiet.plateId);
  });
});

interface ReliefHit {
  uplift: number;
  distance: number;
  boundary: number;
}

function reliefField(seed: number) {
  const params = withParams({ seed });
  const source = tectonicFieldSource(params, createPlateModel(params));
  const out = new Float64Array(7);
  const read = (dir: Vec3): ReliefHit => {
    const len = Math.hypot(dir.x, dir.y, dir.z) || 1;
    source.write({ x: dir.x / len, y: dir.y / len, z: dir.z / len }, out, 0);
    return { uplift: out[1] ?? 0, distance: out[2] ?? 0, boundary: out[5] ?? 0 };
  };
  return { params, read };
}

function unit(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function frame(dir: Vec3): { east: Vec3; north: Vec3 } {
  const pole = Math.abs(dir.y) < 0.85 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const east = unit(cross(pole, dir));
  const north = cross(dir, east);
  return { east, north };
}

function heading(east: Vec3, north: Vec3, yaw: number): Vec3 {
  return unit({
    x: east.x * Math.cos(yaw) + north.x * Math.sin(yaw),
    y: east.y * Math.cos(yaw) + north.y * Math.sin(yaw),
    z: east.z * Math.cos(yaw) + north.z * Math.sin(yaw),
  });
}

function nudge(dir: Vec3, axis: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return unit({
    x: dir.x * c + axis.x * s,
    y: dir.y * c + axis.y * s,
    z: dir.z * c + axis.z * s,
  });
}

function distanceGradient(read: (dir: Vec3) => ReliefHit, origin: Vec3): Vec3 {
  const { east, north } = frame(origin);
  const eps = 0.008;
  const base = read(origin).distance;
  const de = read(nudge(origin, east, eps)).distance - base;
  const dn = read(nudge(origin, north, eps)).distance - base;
  return unit({
    x: east.x * de + north.x * dn,
    y: east.y * de + north.y * dn,
    z: east.z * de + north.z * dn,
  });
}

function walkDistance(
  read: (dir: Vec3) => ReliefHit,
  origin: Vec3,
  steps: number,
  stepAngle: number,
  sign: 1 | -1,
): { distance: number; uplift: number; boundary: number }[] {
  const rows = [{ ...read(origin) }];
  let dir = origin;
  for (let i = 0; i < steps; i++) {
    const gradient = distanceGradient(read, dir);
    const axis = sign < 0 ? { x: -gradient.x, y: -gradient.y, z: -gradient.z } : gradient;
    dir = nudge(dir, axis, stepAngle);
    rows.push({ ...read(dir) });
  }
  return rows;
}

function refine(
  read: (dir: Vec3) => ReliefHit,
  origin: Vec3,
  score: (hit: ReliefHit) => number,
): Vec3 {
  let best = origin;
  let bestScore = score(read(origin));
  const { east, north } = frame(origin);
  for (let ring = 1; ring <= 10; ring++) {
    const ang = ring * 0.005;
    for (let i = 0; i < 12; i++) {
      const candidate = nudge(origin, heading(east, north, (i / 12) * Math.PI * 2), ang);
      const value = score(read(candidate));
      if (value > bestScore) {
        best = candidate;
        bestScore = value;
      }
    }
  }
  return best;
}

describe("mountain belts", () => {
  it("is deterministic along a boundary", () => {
    const first = reliefField(1);
    const second = reliefField(1);
    reliefField(9);
    for (const dir of sphereSamples(24)) {
      expect(second.read(dir)).toEqual(first.read(dir));
    }
  });

  it("drops collision and arc relief across a narrow belt", () => {
    const { read } = reliefField(1);
    let peak: { dir: Vec3; uplift: number } | null = null;
    let arc: { dir: Vec3; uplift: number; distance: number } | null = null;
    let rift: { dir: Vec3; uplift: number } | null = null;
    for (const dir of sphereSamples(1800)) {
      const hit = read(dir);
      if (
        hit.boundary === BoundaryKind.collision &&
        hit.distance < 0.03 &&
        (!peak || hit.uplift > peak.uplift)
      ) {
        peak = { dir, uplift: hit.uplift };
      }
      if (
        hit.boundary === BoundaryKind.subduction &&
        hit.uplift > 0 &&
        (!arc || hit.uplift > arc.uplift)
      ) {
        arc = { dir, uplift: hit.uplift, distance: hit.distance };
      }
      if (hit.boundary === BoundaryKind.rift && (!rift || hit.uplift < rift.uplift)) {
        rift = { dir, uplift: hit.uplift };
      }
    }
    if (!peak || !arc || !rift) throw new Error("expected collision, arc, and rift samples");
    peak = {
      dir: refine(read, peak.dir, (hit) =>
        hit.boundary === BoundaryKind.collision && hit.distance < 0.04 ? hit.uplift : -1,
      ),
      uplift: 0,
    };
    peak.uplift = read(peak.dir).uplift;
    arc = {
      ...arc,
      dir: refine(read, arc.dir, (hit) =>
        hit.boundary === BoundaryKind.subduction && hit.uplift > 0 ? hit.uplift : -1,
      ),
    };
    const arcHit = read(arc.dir);
    arc.uplift = arcHit.uplift;
    arc.distance = arcHit.distance;
    rift = {
      dir: refine(read, rift.dir, (hit) =>
        hit.boundary === BoundaryKind.rift ? -hit.uplift - hit.distance * 40 : -1,
      ),
      uplift: 0,
    };
    rift.uplift = read(rift.dir).uplift;
    expect(peak.uplift).toBeGreaterThan(80);

    const section = walkDistance(read, peak.dir, 22, 0.01, 1);
    const crest = section[0]?.uplift ?? 0;
    const half = section.find((row) => row.distance > 0.012 && row.uplift < crest * 0.5);
    const outer = section.find((row) => row.distance >= 0.11);
    const far = section.filter((row) => row.distance >= 0.18).at(-1) ?? section.at(-1);
    expect(half, JSON.stringify(section)).toBeDefined();
    expect(half?.distance ?? 1).toBeLessThan(0.07);
    expect(outer?.uplift ?? crest, JSON.stringify(section)).toBeLessThan(
      Math.max(crest * 0.12, 20),
    );
    expect(Math.abs(far?.uplift ?? crest)).toBeLessThan(Math.max(crest * 0.08, 25));

    expect(arc.distance).toBeGreaterThan(0.03);
    expect(arc.distance).toBeLessThan(0.15);
    const arcOut = walkDistance(read, arc.dir, 12, 0.008, 1);
    const dropped = arcOut.find((row) => row.uplift < arc.uplift * 0.45);
    expect(dropped, JSON.stringify(arcOut)).toBeDefined();
    expect((dropped?.distance ?? 1) - arc.distance).toBeLessThan(0.06);

    const riftSection = walkDistance(read, rift.dir, 24, 0.01, 1);
    const floor = riftSection.find((row) => row.distance > 0.035 && row.distance < 0.075);
    const rim = [...riftSection].reverse().find((row) => row.distance >= 0.155);
    expect(floor, JSON.stringify(riftSection)).toBeDefined();
    expect(floor?.uplift ?? 0).toBeLessThan(rift.uplift * 0.65);
    if (rim) {
      expect(Math.abs(rim.uplift)).toBeLessThan(Math.abs(rift.uplift) * 0.35);
    }
  });

  it("keeps a long collision run with a lower pass", () => {
    const { read } = reliefField(1);
    let start: Vec3 | null = null;
    let best = 0;
    for (const dir of sphereSamples(1800)) {
      const hit = read(dir);
      if (hit.boundary !== BoundaryKind.collision || hit.distance > 0.02) continue;
      if (hit.uplift > best) {
        best = hit.uplift;
        start = dir;
      }
    }
    if (!start) throw new Error("expected a collision crest");

    const trace = (origin: Vec3, turn: number): number[] => {
      let dir = origin;
      const across = distanceGradient(read, origin);
      const along = unit(cross(origin, across));
      let forward = turn > 0 ? along : { x: -along.x, y: -along.y, z: -along.z };
      const values: number[] = [];
      for (let step = 0; step < 70; step++) {
        const { east, north } = frame(dir);
        const baseYaw = Math.atan2(
          forward.x * north.x + forward.y * north.y + forward.z * north.z,
          forward.x * east.x + forward.y * east.y + forward.z * east.z,
        );
        let bestDir = dir;
        let bestDistance = Number.POSITIVE_INFINITY;
        let bestUplift = 0;
        let bestForward = forward;
        for (let k = -3; k <= 3; k++) {
          const axis = heading(east, north, baseYaw + k * 0.22);
          const side = unit(cross(dir, axis));
          for (const extra of [-0.018, 0, 0.018]) {
            const candidate = nudge(nudge(dir, axis, 0.028), side, extra);
            const hit = read(candidate);
            if (hit.boundary !== BoundaryKind.collision) continue;
            if (hit.distance < bestDistance) {
              bestDistance = hit.distance;
              bestDir = candidate;
              bestUplift = hit.uplift;
              bestForward = axis;
            }
          }
        }
        if (!(bestDistance < 0.035)) break;
        dir = bestDir;
        forward = bestForward;
        values.push(bestUplift);
      }
      return values;
    };

    const run = [...trace(start, -1).reverse(), best, ...trace(start, 1)];
    const threshold = Math.max(...run) * 0.15;
    let longest: number[] = [];
    let current: number[] = [];
    for (const value of run) {
      if (value >= threshold) {
        current.push(value);
      } else {
        if (current.length > longest.length) longest = current;
        current = [];
      }
    }
    if (current.length > longest.length) longest = current;
    const length = longest.length * 0.028;
    const high = Math.max(...longest);
    const inner = longest.slice(
      Math.floor(longest.length * 0.15),
      Math.ceil(longest.length * 0.85),
    );
    const pass = inner.length > 0 ? Math.min(...inner) : 0;
    expect(length, JSON.stringify({ length, high, pass, longest })).toBeGreaterThan(0.45);
    expect(pass, JSON.stringify({ length, high, pass })).toBeLessThan(high * 0.5);
    expect(pass).toBeGreaterThan(0);
  });
});
