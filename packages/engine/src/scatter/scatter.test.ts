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
  lod?: number;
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
      lod: options.lod ?? 8,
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

function plantId(
  placed: {
    kind: Uint8Array;
    family: Uint8Array;
    variant: Uint8Array;
    yaw: Float32Array;
    scale: Float32Array;
  },
  index: number,
): string {
  return [
    placed.kind[index],
    placed.family[index],
    placed.variant[index],
    placed.yaw[index],
    placed.scale[index],
  ].join(":");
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
    expect(countKind(desert.kind, SCATTER_KIND_SHRUB)).toBeLessThan(
      countKind(forest.kind, SCATTER_KIND_TREE) / 2,
    );
    expect(countKind(grass.kind, SCATTER_KIND_GRASS)).toBeLessThan(
      countKind(forest.kind, SCATTER_KIND_TREE),
    );
    expect(countKind(forest.kind, SCATTER_KIND_ROCK)).toBeGreaterThan(
      countKind(grass.kind, SCATTER_KIND_TREE),
    );
    expect(countKind(tundra.kind, SCATTER_KIND_TREE)).toBeLessThan(
      countKind(forest.kind, SCATTER_KIND_TREE),
    );
    expect(countKind(tundra.kind, SCATTER_KIND_SHRUB)).toBeGreaterThan(0);
  });

  it("keeps the same plants when a chunk splits", () => {
    const planet = params({ seed: 4, vegetationDensity: 1.2, rockDensity: 1 });
    const parent = field({
      lod: 10,
      x: 6,
      y: 9,
      biome: biomeIndex("temperate_forest"),
      moisture: 0.75,
    });
    const placed = scatterFromChunk(parent, planet);
    expect(placed.count).toBeGreaterThan(0);
    const childIds: string[] = [];
    for (const dx of [0, 1]) {
      for (const dy of [0, 1]) {
        const child = scatterFromChunk(
          field({
            lod: 11,
            x: 12 + dx,
            y: 18 + dy,
            biome: biomeIndex("temperate_forest"),
            moisture: 0.75,
          }),
          planet,
        );
        for (let index = 0; index < child.count; index += 1) childIds.push(plantId(child, index));
      }
    }
    const parentIds = Array.from({ length: placed.count }, (_, index) => plantId(placed, index));
    expect(childIds.slice().sort()).toEqual(parentIds.slice().sort());
  });

  it("stays under the safety cap on the coarsest instanced tile", () => {
    const planet = params({ vegetationDensity: 2, rockDensity: 2 });
    const lush = scatterFromChunk(
      field({
        lod: 8,
        biome: biomeIndex("tropical_rainforest"),
        moisture: 0.95,
        slope: 0.2,
        sea: 900,
      }),
      planet,
    );
    const rocks = scatterFromChunk(
      field({
        lod: 8,
        x: 20,
        y: 20,
        biome: biomeIndex("bare_rock"),
        moisture: 0.1,
        slope: 0.5,
        sea: 1_200,
      }),
      planet,
    );
    expect(lush.count).toBeGreaterThan(0);
    expect(lush.count).toBeLessThan(SCATTER_CHUNK_BUDGET);
    expect(rocks.count).toBeLessThan(SCATTER_CHUNK_BUDGET);
    for (let kind = 0; kind < SCATTER_KIND_BUDGET.length; kind += 1) {
      expect(countKind(lush.kind, kind)).toBeLessThan(SCATTER_KIND_BUDGET[kind] ?? 0);
      expect(countKind(rocks.kind, kind)).toBeLessThan(SCATTER_KIND_BUDGET[kind] ?? 0);
    }
  });

  it("accepts only a fine grid step", () => {
    const planet = defaultPlanetParams();
    expect(chunkAcceptsScatter(planet, { face: 0, lod: 0, x: 0, y: 0 })).toBe(false);
    let maxFine = 0;
    let minCoarse = Number.POSITIVE_INFINITY;
    for (const face of [0, 1, 2, 3, 4, 5] as const) {
      for (const x of [0, 40, 200]) {
        for (const y of [0, 90, 255]) {
          const fine = { face, lod: 8 as const, x, y };
          const coarse = { face, lod: 7 as const, x: Math.floor(x / 2), y: Math.floor(y / 2) };
          maxFine = Math.max(maxFine, chunkGridStepMeters(planet, fine));
          minCoarse = Math.min(minCoarse, chunkGridStepMeters(planet, coarse));
        }
      }
    }
    expect(maxFine).toBeLessThanOrEqual(SCATTER_MAX_GRID_STEP);
    expect(minCoarse).toBeGreaterThan(SCATTER_MAX_GRID_STEP);
    expect(chunkAcceptsScatter(planet, { face: 0, lod: 8, x: 0, y: 0 })).toBe(true);
    expect(chunkAcceptsScatter(planet, { face: 0, lod: 7, x: 0, y: 0 })).toBe(false);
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

  it("keeps plant colors bright enough to tint a textured model", () => {
    const placed = scatterFromChunk(field({}), params());
    expect(placed.count).toBeGreaterThan(0);
    let plants = 0;
    for (let index = 0; index < placed.count; index += 1) {
      const red = placed.color[index * 3] ?? 0;
      const green = placed.color[index * 3 + 1] ?? 0;
      const blue = placed.color[index * 3 + 2] ?? 0;
      if ((placed.kind[index] ?? 0) === SCATTER_KIND_ROCK) {
        expect(red).toBeGreaterThan(40);
        continue;
      }
      plants += 1;
      expect(red).toBeGreaterThan(200);
      expect(green).toBeGreaterThan(200);
      expect(blue).toBeGreaterThan(200);
    }
    expect(plants).toBeGreaterThan(0);
  });
});
