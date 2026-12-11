import { describe, expect, it } from "vitest";
import { CHUNK_GRID_SIZE, chunkGridStepMeters } from "../chunk";
import type { CubeFaceIndex } from "../cubeSphere";
import { biomeIndex } from "../data/biomes";
import { defaultPlanetParams } from "../params";
import type { PlanetParams } from "../params";
import { createPlanet } from "../planet";
import {
  SCATTER_CHUNK_BUDGET,
  SCATTER_KIND_BUDGET,
  SCATTER_KIND_GRASS,
  SCATTER_KIND_ROCK,
  SCATTER_KIND_SHRUB,
  SCATTER_KIND_TREE,
  SCATTER_MAX_GRID_STEP,
  chunkAcceptsScatter,
  keepScatterInstance,
  scatterFromChunk,
  scatterQualityProfile,
} from "./scatter";
import type { ScatterField } from "./scatter";

const GRID = CHUNK_GRID_SIZE;
const SURFACE = GRID * GRID;

function params(overrides: Partial<PlanetParams> = {}): PlanetParams {
  return { ...defaultPlanetParams(), ...overrides };
}

function field(options: {
  step?: number;
  biome?: number;
  slope?: number;
  sea?: number;
  moisture?: number;
  river?: number;
  lake?: number;
  glacier?: number;
  water?: number;
  material?: number;
  seed?: number;
  face?: number;
  x?: number;
  y?: number;
}): ScatterField {
  const step = options.step ?? 4;
  const positions = new Float32Array(SURFACE * 3);
  const height = new Float32Array(SURFACE);
  const seaRelativeHeight = new Float32Array(SURFACE);
  const slope = new Float32Array(SURFACE);
  const biomeId = new Float32Array(SURFACE);
  const materialId = new Float32Array(SURFACE);
  const moisture = new Float32Array(SURFACE);
  const riverMask = new Float32Array(SURFACE);
  const lakeMask = new Float32Array(SURFACE);
  const glacier = new Float32Array(SURFACE);
  const waterLevel = new Float32Array(SURFACE);
  waterLevel.fill(Number.NaN);
  const sea = options.sea ?? 180;
  for (let j = 0; j < GRID; j += 1) {
    for (let i = 0; i < GRID; i += 1) {
      const index = j * GRID + i;
      positions[index * 3] = i * step;
      positions[index * 3 + 1] = sea;
      positions[index * 3 + 2] = j * step;
      height[index] = sea;
      seaRelativeHeight[index] = sea;
      slope[index] = options.slope ?? 0.12;
      biomeId[index] = options.biome ?? biomeIndex("temperate_forest");
      materialId[index] = options.material ?? 1;
      moisture[index] = options.moisture ?? 0.7;
      riverMask[index] = options.river ?? 0;
      lakeMask[index] = options.lake ?? 0;
      glacier[index] = options.glacier ?? 0;
      if (options.water !== undefined) waterLevel[index] = options.water;
    }
  }
  return {
    request: {
      face: (options.face ?? 0) as CubeFaceIndex,
      lod: 12,
      x: options.x ?? 3,
      y: options.y ?? 4,
    },
    positions,
    height,
    seaRelativeHeight,
    slope,
    biomeId,
    materialId,
    moisture,
    riverMask,
    lakeMask,
    glacier,
    waterLevel,
  };
}

function countKind(kind: Uint8Array, id: number): number {
  let count = 0;
  for (const value of kind) if (value === id) count += 1;
  return count;
}

describe("surface scatter", () => {
  it("is deterministic for the same chunk and seed", () => {
    const chunk = field({});
    const planet = params({ seed: 7, vegetationDensity: 1, rockDensity: 0.7 });
    const first = scatterFromChunk(chunk, planet);
    const second = scatterFromChunk(chunk, planet);
    expect(first.count).toBeGreaterThan(0);
    expect(Array.from(first.positions)).toEqual(Array.from(second.positions));
    expect(Array.from(first.kind)).toEqual(Array.from(second.kind));
    expect(Array.from(first.yaw)).toEqual(Array.from(second.yaw));
    expect(Array.from(first.family)).toEqual(Array.from(second.family));
    expect(Array.from(first.rank)).toEqual(Array.from(second.rank));
  });

  it("changes placement when the seed changes", () => {
    const chunk = field({});
    const first = scatterFromChunk(field({}), params({ seed: 1 }));
    const second = scatterFromChunk(chunk, params({ seed: 99 }));
    expect(Array.from(first.positions)).not.toEqual(Array.from(second.positions));
  });

  it("places nothing on water", () => {
    const ocean = scatterFromChunk(field({ sea: -8, biome: biomeIndex("ocean") }), params());
    expect(ocean.count).toBe(0);
    const lake = scatterFromChunk(field({ lake: 0.9 }), params());
    expect(lake.count).toBe(0);
    const river = scatterFromChunk(field({ river: 0.95, water: 400, sea: 180 }), params());
    expect(river.count).toBe(0);
  });

  it("places nothing on slopes past the kind limits", () => {
    const cliff = scatterFromChunk(field({ slope: 1.3, biome: biomeIndex("bare_rock") }), params());
    expect(cliff.count).toBe(0);
    const steep = scatterFromChunk(
      field({ slope: 0.95, biome: biomeIndex("bare_rock"), moisture: 0.2, sea: 900 }),
      params({ vegetationDensity: 2, rockDensity: 2 }),
    );
    expect(countKind(steep.kind, SCATTER_KIND_TREE)).toBe(0);
    expect(countKind(steep.kind, SCATTER_KIND_SHRUB)).toBe(0);
    expect(countKind(steep.kind, SCATTER_KIND_GRASS)).toBe(0);
    expect(countKind(steep.kind, SCATTER_KIND_ROCK)).toBeGreaterThan(0);
  });

  it("keeps trees off a river bank and still allows grass", () => {
    const bank = scatterFromChunk(
      field({ river: 0.7, biome: biomeIndex("grassland"), moisture: 0.55 }),
      params({ vegetationDensity: 1.4, rockDensity: 1 }),
    );
    expect(countKind(bank.kind, SCATTER_KIND_TREE)).toBe(0);
    expect(countKind(bank.kind, SCATTER_KIND_ROCK)).toBe(0);
    expect(countKind(bank.kind, SCATTER_KIND_GRASS)).toBeGreaterThan(0);
  });

  it("stays inside the per-chunk budget", () => {
    const lush = scatterFromChunk(
      field({ biome: biomeIndex("tropical_rainforest"), moisture: 0.9, slope: 0.08 }),
      params({ vegetationDensity: 2, rockDensity: 2 }),
    );
    expect(lush.count).toBeLessThanOrEqual(SCATTER_CHUNK_BUDGET);
    expect(lush.count).toBeGreaterThan(0);
    for (let kind = 0; kind < SCATTER_KIND_BUDGET.length; kind += 1) {
      expect(countKind(lush.kind, kind)).toBeLessThanOrEqual(SCATTER_KIND_BUDGET[kind] ?? 0);
    }
  });

  it("skips a coarse chunk and a density of zero", () => {
    expect(scatterFromChunk(field({ step: SCATTER_MAX_GRID_STEP + 4 }), params()).count).toBe(0);
    expect(
      scatterFromChunk(field({}), params({ vegetationDensity: 0, rockDensity: 0 })).count,
    ).toBe(0);
    const rocks = scatterFromChunk(
      field({ biome: biomeIndex("desert"), moisture: 0.08, slope: 0.4 }),
      params({ vegetationDensity: 0, rockDensity: 1.5 }),
    );
    expect(countKind(rocks.kind, SCATTER_KIND_TREE)).toBe(0);
    expect(countKind(rocks.kind, SCATTER_KIND_GRASS)).toBe(0);
    expect(countKind(rocks.kind, SCATTER_KIND_ROCK)).toBeGreaterThan(0);
  });

  it("gives forests, grassland, desert, and tundra different mixes", () => {
    const planet = params({ vegetationDensity: 1.2, rockDensity: 0.8 });
    const forest = scatterFromChunk(
      field({ step: 0.7, biome: biomeIndex("temperate_forest"), moisture: 0.75 }),
      planet,
    );
    const grass = scatterFromChunk(
      field({ step: 0.7, biome: biomeIndex("grassland"), moisture: 0.4, x: 8 }),
      planet,
    );
    const desert = scatterFromChunk(
      field({ step: 0.7, biome: biomeIndex("desert"), moisture: 0.08, slope: 0.2, x: 9 }),
      planet,
    );
    const tundra = scatterFromChunk(
      field({ step: 0.7, biome: biomeIndex("tundra"), moisture: 0.3, sea: 400, x: 10 }),
      planet,
    );
    expect(countKind(forest.kind, SCATTER_KIND_TREE)).toBeGreaterThan(
      countKind(grass.kind, SCATTER_KIND_TREE),
    );
    expect(countKind(grass.kind, SCATTER_KIND_GRASS)).toBeGreaterThan(0);
    expect(countKind(desert.kind, SCATTER_KIND_TREE)).toBe(0);
    expect(countKind(desert.kind, SCATTER_KIND_SHRUB)).toBeGreaterThan(0);
    expect(countKind(tundra.kind, SCATTER_KIND_TREE)).toBeLessThan(
      countKind(forest.kind, SCATTER_KIND_TREE),
    );
    expect(countKind(tundra.kind, SCATTER_KIND_SHRUB)).toBeGreaterThan(0);
  });

  it("keeps spacing when a chunk is smaller than the spacing", () => {
    const planet = params({ vegetationDensity: 1, rockDensity: 1 });
    let trees = 0;
    const chunks = 400;
    for (let x = 0; x < chunks; x += 1) {
      const placed = scatterFromChunk(
        field({
          step: 0.05,
          biome: biomeIndex("temperate_forest"),
          moisture: 0.8,
          x,
          y: 3,
        }),
        planet,
      );
      trees += countKind(placed.kind, SCATTER_KIND_TREE);
      expect(countKind(placed.kind, SCATTER_KIND_TREE)).toBeLessThanOrEqual(1);
    }
    const edge = 32 * 0.05;
    const expected = chunks * (edge / 4.5) ** 2;
    expect(trees).toBeGreaterThan(0);
    expect(trees).toBeLessThan(chunks / 2);
    expect(trees).toBeLessThan(expected * 3);
  });

  it("accepts only a fine grid step", () => {
    const planet = defaultPlanetParams();
    expect(chunkAcceptsScatter(planet, { face: 0, lod: 0, x: 0, y: 0 })).toBe(false);
    let fine = { face: 0 as const, lod: 1, x: 0, y: 0 };
    for (let lod = 1; lod <= 16; lod += 1) {
      const request = { face: 0 as const, lod, x: 0, y: 0 };
      if (chunkGridStepMeters(planet, request) <= SCATTER_MAX_GRID_STEP) {
        fine = request;
        break;
      }
    }
    expect(chunkAcceptsScatter(planet, fine)).toBe(true);
  });

  it("matches a real chunk when sampled twice", () => {
    const planetParams = params({
      seed: 3,
      continentOctaves: 1,
      mountainOctaves: 1,
      hillOctaves: 1,
      detailOctaves: 1,
      mountainStrength: 0.2,
      hillStrength: 0.1,
    });
    let request = { face: 1 as const, lod: 8, x: 40, y: 40 };
    for (let lod = 8; lod <= 16; lod += 1) {
      const candidate = { face: 1 as const, lod, x: 2 ** (lod - 3), y: 2 ** (lod - 3) };
      if (chunkGridStepMeters(planetParams, candidate) <= SCATTER_MAX_GRID_STEP) {
        request = candidate;
        break;
      }
    }
    const planet = createPlanet(planetParams);
    const chunk = planet.buildChunk(request);
    const first = scatterFromChunk(chunk, planetParams);
    const second = scatterFromChunk(chunk, planetParams);
    expect(Array.from(first.positions)).toEqual(Array.from(second.positions));
    expect(Array.from(first.kind)).toEqual(Array.from(second.kind));
    expect(first.count).toBeLessThanOrEqual(SCATTER_CHUNK_BUDGET);
  }, 120_000);

  it("scales the quality presets without changing the low-rank prefix", () => {
    const low = scatterQualityProfile("low");
    const medium = scatterQualityProfile("medium");
    const high = scatterQualityProfile("high");
    expect(low.grass).toBe(false);
    expect(medium.grass).toBe(true);
    expect(high.budgetScale).toBe(1);
    expect(keepScatterInstance(10, low.budgetScale, SCATTER_KIND_TREE, low.grass)).toBe(true);
    expect(keepScatterInstance(255, low.budgetScale, SCATTER_KIND_TREE, low.grass)).toBe(false);
    expect(keepScatterInstance(0, low.budgetScale, SCATTER_KIND_GRASS, low.grass)).toBe(false);
    expect(keepScatterInstance(0, high.budgetScale, SCATTER_KIND_GRASS, high.grass)).toBe(true);
  });
});
