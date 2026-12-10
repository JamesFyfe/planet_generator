import { describe, expect, it } from "vitest";
import { CHUNK_GRID_SIZE, buildChunk } from "../chunk";
import { climateCellCount, climateCellDirection, climateCellIndex } from "../climate/grid";
import { angularDistance } from "../vec3";
import { climateBake } from "../climate/bake";
import { defaultPlanetParams } from "../params";
import { getGlobalBake } from "../tectonics/bake";
import { createHydrologyBake, hydrologyBake, sampleHydrology } from "./bake";
import { HYDRO_NEIGHBOR_SLOTS, hydroNeighbors } from "./neighbors";
import { simulateHydrology } from "./simulate";
import type { HydroGrid } from "./simulate";

function faceOf(index: number, resolution: number): number {
  return Math.floor(index / (resolution * resolution));
}

describe("cube-face neighbors", () => {
  const resolution = 8;

  it("keeps every neighbor within two cell steps, including corners", () => {
    const neighbors = hydroNeighbors(resolution);
    const count = climateCellCount(resolution);
    const limit = (3 * Math.PI) / 2 / resolution;
    for (let index = 0; index < count; index++) {
      const here = climateCellDirection(index, resolution);
      const base = index * HYDRO_NEIGHBOR_SLOTS;
      let links = 0;
      for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
        const next = neighbors[base + slot] ?? -1;
        if (next < 0) continue;
        links += 1;
        expect(next).not.toBe(index);
        const there = climateCellDirection(next, resolution);
        expect(angularDistance(here, there)).toBeLessThan(limit);
        expect(angularDistance(here, there)).toBeGreaterThan(limit / 20);
      }
      expect(links).toBeGreaterThanOrEqual(3);
    }
  });

  it("links edge steps both ways, including onto the next face", () => {
    const neighbors = hydroNeighbors(resolution);
    const count = climateCellCount(resolution);
    const perFace = resolution * resolution;
    let crossed = 0;
    for (let index = 0; index < count; index++) {
      const local = index % perFace;
      const x = local % resolution;
      const y = Math.floor(local / resolution);
      // Corners are where three faces meet. A diagonal there can collapse,
      // so symmetry is required on edges and interiors, not on the corner cell.
      if (x === 0 && y === 0) continue;
      if (x === 0 && y === resolution - 1) continue;
      if (x === resolution - 1 && y === 0) continue;
      if (x === resolution - 1 && y === resolution - 1) continue;
      const base = index * HYDRO_NEIGHBOR_SLOTS;
      for (let slot = 0; slot < 4; slot++) {
        const next = neighbors[base + slot] ?? -1;
        expect(next).toBeGreaterThanOrEqual(0);
        // The way back is not the same UV slot: the neighbor face is rotated.
        let returns = false;
        const reverse = next * HYDRO_NEIGHBOR_SLOTS;
        for (let back = 0; back < HYDRO_NEIGHBOR_SLOTS; back++) {
          if (neighbors[reverse + back] === index) returns = true;
        }
        expect(returns).toBe(true);
        if (faceOf(next, resolution) !== faceOf(index, resolution)) crossed += 1;
      }
    }
    expect(crossed).toBeGreaterThan(0);
  });

  it("connects the three cells that meet at a cube corner", () => {
    const corner = resolution - 1;
    const positiveX = climateCellIndex(0, corner, corner, resolution);
    const positiveY = climateCellIndex(2, corner, corner, resolution);
    const negativeZ = climateCellIndex(5, 0, corner, resolution);
    const neighbors = hydroNeighbors(resolution);
    const linked = (from: number, to: number) => {
      const base = from * HYDRO_NEIGHBOR_SLOTS;
      for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
        if (neighbors[base + slot] === to) return true;
      }
      return false;
    };
    expect(linked(positiveX, positiveY) || linked(positiveY, positiveX)).toBe(true);
    expect(linked(positiveX, negativeZ) || linked(negativeZ, positiveX)).toBe(true);
    expect(linked(positiveY, negativeZ) || linked(negativeZ, positiveY)).toBe(true);
    const a = climateCellDirection(positiveX, resolution);
    const b = climateCellDirection(positiveY, resolution);
    const c = climateCellDirection(negativeZ, resolution);
    const limit = (2.5 * Math.PI) / 2 / resolution;
    expect(angularDistance(a, b)).toBeLessThan(limit);
    expect(angularDistance(a, c)).toBeLessThan(limit);
    expect(angularDistance(b, c)).toBeLessThan(limit);
  });
});

describe("synthetic drainage across a face edge", () => {
  it("flows downhill onto the lower face", () => {
    const resolution = 8;
    const count = climateCellCount(resolution);
    const height = new Float32Array(count);
    const rainfall = new Float32Array(count);
    const temperature = new Float32Array(count);
    const moisture = new Float32Array(count);
    for (let index = 0; index < count; index++) {
      const dir = climateCellDirection(index, resolution);
      // Lower toward +X. The cap past x = 0.82 is the ocean.
      height[index] = (1 - dir.x) * 1_000;
      rainfall[index] = 1;
      temperature[index] = 10;
      moisture[index] = 0.5;
    }
    const grid = simulateHydrology({
      resolution,
      height,
      rainfall,
      temperature,
      moisture,
      seaLevel: 180,
      radius: 50_000,
      riverDensity: 1,
      rainfallScale: 1,
      lakeSizeThreshold: 1e12,
      carvingStrength: 40,
      glacierExtent: 0,
    });

    const edge = climateCellIndex(4, resolution - 1, 3, resolution);
    expect(grid.ocean[edge]).toBe(0);
    const downstream = grid.flow[edge] ?? -1;
    expect(downstream).toBeGreaterThanOrEqual(0);
    const here = climateCellDirection(edge, resolution);
    const there = climateCellDirection(downstream, resolution);
    expect(there.x).toBeGreaterThan(here.x - 1e-4);
    expect(faceOf(downstream, resolution)).toBe(0);

    expectDrainage(grid, height);
  });
});

describe("planet hydrology", () => {
  const params = defaultPlanetParams();

  it("is deterministic and finishes inside the bake budget", () => {
    getGlobalBake(params);
    climateBake(params);
    const first = createHydrologyBake(params);
    const second = createHydrologyBake(params);
    expect(Array.from(second.grid.flow)).toEqual(Array.from(first.grid.flow));
    expect(Array.from(second.grid.accumulation)).toEqual(Array.from(first.grid.accumulation));
    expect(Array.from(second.grid.river)).toEqual(Array.from(first.grid.river));
    expect(Array.from(second.grid.lake)).toEqual(Array.from(first.grid.lake));
    // Plates and climate are already cached. This is the hydrology pass.
    expect(first.buildMs).toBeLessThan(2_000);
    expect(hydrologyBake(params)).toBe(hydrologyBake(params));
  });

  it("sends every river downhill into a lake or the ocean, and on to an outlet", () => {
    const grid = hydrologyBake(params).grid;
    let rivers = 0;
    let merges = 0;
    let reachedOcean = 0;
    let reachedLake = 0;
    for (let index = 0; index < grid.count; index++) {
      if (!grid.river[index]) continue;
      rivers += 1;
      const next = grid.flow[index] ?? -1;
      expect(next).toBeGreaterThanOrEqual(0);
      const intoLake = (grid.lake[next] ?? -1) >= 0;
      const intoOcean = grid.ocean[next] === 1;
      const height = macro(params, index);
      const nextHeight = macro(params, next);
      expect(intoLake || intoOcean || nextHeight <= height + 0.25).toBe(true);
      if (
        grid.river[next] &&
        (grid.accumulation[next] ?? 0) > (grid.accumulation[index] ?? 0) + 1
      ) {
        merges += 1;
      }
      const end = trace(grid, index);
      if (grid.ocean[end]) reachedOcean += 1;
      else if ((grid.lake[end] ?? -1) >= 0 || (grid.terminal[end] ?? 0) === 1) reachedLake += 1;
      else expect(grid.flow[end]).toBe(-1);
    }
    expect(rivers).toBeGreaterThan(20);
    expect(merges).toBeGreaterThan(0);
    expect(reachedOcean + reachedLake).toBe(rivers);
  });

  it("matches rivers across a chunk edge and a cube-face edge", () => {
    const left = buildChunk(params, { face: 0, lod: 2, x: 1, y: 1 });
    const right = buildChunk(params, { face: 0, lod: 2, x: 2, y: 1 });
    expectEdgeMatch(left, right);
    // +X at u = 1 is the same edge as -Z at u = -1.
    const east = buildChunk(params, { face: 0, lod: 1, x: 1, y: 0 });
    const far = buildChunk(params, { face: 5, lod: 1, x: 0, y: 0 });
    expectEdgeMatch(east, far);
  });

  it("moves the channel off the bake grid between cell centers", () => {
    const bake = hydrologyBake(params);
    const grid = bake.grid;
    let wiggled = 0;
    for (let index = 0; index < grid.count && wiggled < 3; index++) {
      if (!grid.river[index] || (grid.width[index] ?? 0) < 80) continue;
      const dir = climateCellDirection(index, bake.resolution);
      const center = sampleHydrology(params, dir);
      const nudged = {
        x: dir.x + 0.002,
        y: dir.y + 0.001,
        z: dir.z - 0.0015,
      };
      const off = sampleHydrology(params, nudged);
      if (center.riverMask > 0.4 && Math.abs(center.riverMask - off.riverMask) > 0.02) {
        wiggled += 1;
      }
    }
    expect(wiggled).toBeGreaterThan(0);
  });
});

function sameNumber(left: number | undefined, right: number | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  if (Number.isNaN(left) && Number.isNaN(right)) return true;
  return left === right;
}

function expectEdgeMatch(
  left: ReturnType<typeof buildChunk>,
  right: ReturnType<typeof buildChunk>,
): void {
  for (let j = 0; j < CHUNK_GRID_SIZE; j++) {
    const a = j * CHUNK_GRID_SIZE + (CHUNK_GRID_SIZE - 1);
    const b = j * CHUNK_GRID_SIZE;
    expect(sameNumber(left.riverMask[a], right.riverMask[b])).toBe(true);
    expect(sameNumber(left.height[a], right.height[b])).toBe(true);
    expect(sameNumber(left.lakeLevel[a], right.lakeLevel[b])).toBe(true);
    expect(sameNumber(left.waterLevel[a], right.waterLevel[b])).toBe(true);
    expect(sameNumber(left.glacier[a], right.glacier[b])).toBe(true);
  }
}

function expectDrainage(grid: HydroGrid, height: Float32Array): void {
  for (let index = 0; index < grid.count; index++) {
    if (!grid.river[index]) continue;
    const next = grid.flow[index] ?? -1;
    expect(next).toBeGreaterThanOrEqual(0);
    const intoLake = (grid.lake[next] ?? -1) >= 0;
    const intoOcean = grid.ocean[next] === 1;
    const downhill = (height[next] ?? 0) <= (height[index] ?? 0) + 0.25;
    expect(intoLake || intoOcean || downhill).toBe(true);
    const end = trace(grid, index);
    expect(grid.ocean[end] === 1 || (grid.lake[end] ?? -1) >= 0 || (grid.flow[end] ?? 0) < 0).toBe(
      true,
    );
  }
}

function trace(grid: HydroGrid, start: number): number {
  let index = start;
  const seen = new Uint8Array(grid.count);
  for (let step = 0; step < grid.count; step++) {
    if (grid.ocean[index]) return index;
    if (seen[index]) return index;
    seen[index] = 1;
    const next = grid.flow[index] ?? -1;
    if (next < 0) return index;
    const enteredLake = (grid.lake[next] ?? -1) >= 0;
    const alreadyTerminal = (grid.lake[index] ?? -1) >= 0 && grid.terminal[index] === 1;
    if (enteredLake && !alreadyTerminal) return next;
    index = next;
  }
  return index;
}

function macro(params: ReturnType<typeof defaultPlanetParams>, index: number): number {
  const bake = hydrologyBake(params);
  return bake.macroHeight[index] ?? 0;
}
