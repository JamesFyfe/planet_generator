import { describe, expect, it } from "vitest";
import { biomeIndex } from "../data/biomes";
import type { PlanetParams } from "../params";
import { defaultPlanetParams } from "../params";
import { reliefScale } from "../relief";
import { shoreWidthMeters } from "../shore";
import type { Vec3 } from "../noise/domainWarp";
import { cross, normalize } from "../vec3";
import { sampleClimate } from "./bake";
import { classifyBiome } from "./classify";
import { climateCellCount, climateCellDirection } from "./grid";
import { applySubBiome } from "./subbiome";

const OCEAN = biomeIndex("ocean");
const ICE = biomeIndex("ice_cap");
const TUNDRA = biomeIndex("tundra");
const BOREAL = biomeIndex("boreal_forest");
const TEMPERATE = biomeIndex("temperate_forest");
const GRASSLAND = biomeIndex("grassland");
const SAVANNA = biomeIndex("savanna");
const DESERT = biomeIndex("desert");
const RAINFOREST = biomeIndex("tropical_rainforest");
const ALPINE = biomeIndex("alpine");
const WETLAND = biomeIndex("wetland");
const ROCK = biomeIndex("bare_rock");
const BEACH = biomeIndex("beach");

const FOREST = new Set([TEMPERATE, BOREAL, RAINFOREST]);

const COMPATIBLE = new Set<string>([
  pair(TEMPERATE, GRASSLAND),
  pair(BOREAL, GRASSLAND),
  pair(BOREAL, TUNDRA),
  pair(TUNDRA, BOREAL),
  pair(SAVANNA, GRASSLAND),
  pair(RAINFOREST, GRASSLAND),
  pair(DESERT, GRASSLAND),
]);

function pair(parent: number, local: number): string {
  return `${parent}:${local}`;
}

function withParams(patch: Partial<PlanetParams>): PlanetParams {
  return { ...defaultPlanetParams(), ...patch };
}

function parentChoice(params: PlanetParams, direction: Vec3, height: number, slope = 0.05) {
  const point = sampleClimate(params, direction, height, slope);
  return {
    point,
    parent: classifyBiome({
      temperature: point.temperature,
      moisture: point.moisture,
      seaRelativeHeight: height,
      slope,
      materialId: point.materialId,
      shoreWidth: shoreWidthMeters(params.radius, params.amplitude * reliefScale(params.radius)),
      sharpness: params.biomeSharpness,
    }),
  };
}

function tangentBasis(direction: Vec3): [Vec3, Vec3] {
  const hint = Math.abs(direction.y) < 0.85 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const east = normalize(cross(hint, direction));
  const north = cross(direction, east);
  return [east, north];
}

function disc(center: Vec3, radius: number, count: number): Vec3[] {
  const [east, north] = tangentBasis(center);
  const points: Vec3[] = [center];
  for (let index = 0; index < count; index++) {
    const angle = Math.sqrt((index + 0.5) / count) * radius;
    const theta = index * 2.399963;
    const cosine = Math.cos(theta);
    const sine = Math.sin(theta);
    const tangent = {
      x: east.x * cosine + north.x * sine,
      y: east.y * cosine + north.y * sine,
      z: east.z * cosine + north.z * sine,
    };
    const along = Math.cos(angle);
    const aside = Math.sin(angle);
    points.push(
      normalize({
        x: center.x * along + tangent.x * aside,
        y: center.y * along + tangent.y * aside,
        z: center.z * along + tangent.z * aside,
      }),
    );
  }
  return points;
}

describe("sub-biomes", () => {
  it("is deterministic for the same params, seed, and direction", () => {
    const params = defaultPlanetParams();
    const direction = { x: 0.2, y: -0.4, z: 0.5 };
    const first = sampleClimate(params, direction, 180, 0.08);
    const second = sampleClimate(params, direction, 180, 0.08);
    expect(second.biomeId).toBe(first.biomeId);
    expect(second).toEqual(first);

    const choice = {
      biomeId: TEMPERATE,
      secondaryBiomeId: TEMPERATE,
      weight: 1,
    };
    const climate = { temperature: 14, moisture: 0.7 };
    expect(applySubBiome(params, direction, choice, climate)).toEqual(
      applySubBiome(params, direction, choice, climate),
    );
    expect(applySubBiome(withParams({ seed: 2 }), direction, choice, climate)).toEqual(
      applySubBiome(withParams({ seed: 2 }), direction, choice, climate),
    );
  });

  it("keeps the same patch when the radius changes", () => {
    const choice = { biomeId: TEMPERATE, secondaryBiomeId: GRASSLAND, weight: 1 };
    const climate = { temperature: 14, moisture: 0.7 };
    let switches = 0;
    for (let index = 0; index < 64; index++) {
      const theta = index * 0.7;
      const direction = {
        x: Math.cos(theta),
        y: Math.sin(theta * 0.37),
        z: Math.sin(theta),
      };
      const large = applySubBiome(withParams({ radius: 50_000 }), direction, choice, climate);
      const small = applySubBiome(withParams({ radius: 8_000 }), direction, choice, climate);
      expect(small.biomeId).toBe(large.biomeId);
      if (large.biomeId !== TEMPERATE) switches += 1;
    }
    expect(switches).toBeGreaterThan(0);
  });

  it("leaves ocean, ice, and the other overrides on their own id", () => {
    const params = defaultPlanetParams();
    const climate = { temperature: 16, moisture: 0.5 };
    const direction = { x: 0.4, y: 0.2, z: 0.9 };
    for (const id of [OCEAN, ICE, ALPINE, WETLAND, ROCK, BEACH]) {
      const choice = { biomeId: id, secondaryBiomeId: TEMPERATE, weight: 0.7 };
      expect(applySubBiome(params, direction, choice, climate).biomeId).toBe(id);
    }

    for (let index = 0; index < 48; index++) {
      const theta = (index / 48) * Math.PI * 2;
      const direction = { x: Math.cos(theta), y: Math.sin(theta) * 0.15, z: Math.sin(theta) };
      const ocean = parentChoice(params, direction, -40, 0);
      expect(ocean.point.biomeId).toBe(ocean.parent.biomeId);
      expect([OCEAN, ICE]).toContain(ocean.point.biomeId);
    }

    const pole = parentChoice(params, { x: 0, y: 1, z: 0 }, 200, 0.05);
    expect(pole.parent.biomeId).toBe(ICE);
    expect(pole.point.biomeId).toBe(ICE);
  });

  it("keeps a desert sample out of the rainforest", () => {
    const params = defaultPlanetParams();
    const count = climateCellCount();
    let deserts = 0;
    let scrub = 0;
    for (let index = 0; index < count; index++) {
      const direction = climateCellDirection(index);
      const probed = sampleClimate(params, direction, 400, 0.05);
      if (probed.temperature < 10 || probed.moisture > 0.2) continue;
      const { point, parent } = parentChoice(params, direction, 400, 0.05);
      if (parent.biomeId !== DESERT) continue;
      deserts += 1;
      expect(FOREST.has(point.biomeId)).toBe(false);
      expect(point.biomeId).not.toBe(RAINFOREST);
      expect([DESERT, GRASSLAND]).toContain(point.biomeId);
      if (point.biomeId === GRASSLAND) scrub += 1;
    }
    expect(deserts).toBeGreaterThan(8);
    expect(scrub).toBeGreaterThan(0);
    expect(scrub).toBeLessThan(deserts * 0.5);
  });

  it("shows the parent and a minority alternate inside one climate region", () => {
    const params = defaultPlanetParams();
    const height = 400;
    const wanted = new Set([TEMPERATE, GRASSLAND, SAVANNA, BOREAL]);
    let found: { parent: number; local: Map<number, number> } | null = null;

    for (let row = 1; row < 28 && !found; row++) {
      const phi = (row / 28) * Math.PI;
      for (let col = 0; col < 48 && !found; col++) {
        const theta = (col / 48) * Math.PI * 2;
        const center = {
          x: Math.sin(phi) * Math.cos(theta),
          y: Math.cos(phi),
          z: Math.sin(phi) * Math.sin(theta),
        };
        const probe = parentChoice(params, center, height);
        if (!wanted.has(probe.parent.biomeId)) continue;
        const counts = new Map<number, number>();
        let uniform = true;
        for (const direction of disc(center, 7_000 / params.radius, 48)) {
          const sample = parentChoice(params, direction, height);
          if (sample.parent.biomeId !== probe.parent.biomeId) {
            uniform = false;
            break;
          }
          counts.set(sample.point.biomeId, (counts.get(sample.point.biomeId) ?? 0) + 1);
        }
        if (!uniform) continue;
        const parentCount = counts.get(probe.parent.biomeId) ?? 0;
        const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
        const alternates = [...counts.entries()].filter(([id]) => id !== probe.parent.biomeId);
        if (alternates.length === 0 || parentCount <= total - parentCount) continue;
        found = { parent: probe.parent.biomeId, local: counts };
      }
    }

    expect(found, "no parent region contained a minority alternate").not.toBeNull();
    if (!found) return;
    for (const [id, count] of found.local) {
      if (id === found.parent) continue;
      expect(count).toBeGreaterThan(0);
      expect(COMPATIBLE.has(pair(found.parent, id))).toBe(true);
    }
  });
});
