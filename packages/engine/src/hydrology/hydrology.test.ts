import { describe, expect, it } from "vitest";
import { cubeFacePoint } from "../cubeSphere";
import { CHUNK_GRID_SIZE, buildChunk } from "../chunk";
import { climateCellCount, climateCellDirection, climateCellIndex } from "../climate/grid";
import type { Vec3 } from "../noise/domainWarp";
import { angularDistance } from "../vec3";
import { climateBake } from "../climate/bake";
import { createPlanet } from "../planet";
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

describe("lake basins", () => {
  const resolution = 16;

  it("fills a flat valley and leaves a shallow dent dry", () => {
    const center = climateCellDirection(climateCellIndex(2, 8, 8, resolution), resolution);
    const valley = field(resolution, (dir) => {
      if (dir.y < -0.35) return -100;
      const ang = angularDistance(dir, center);
      if (ang < 0.35) return 90;
      if (ang < 0.75) return 90 + ((ang - 0.35) / 0.4) * 520;
      return 700;
    });
    const grid = runHydro(valley, resolution);
    expect(countRendered(grid)).toBeGreaterThan(8);
    const floor = climateCellIndex(2, 8, 8, resolution);
    expect(grid.renderLake[floor]).toBe(1);
    expect(grid.lakeLevel[floor] ?? 0).toBeGreaterThan((valley[floor] ?? 0) + 40);

    const dent = field(resolution, (dir) => (dir.y < -0.35 ? -100 : 400));
    const dentCenter = climateCellIndex(2, 8, 8, resolution);
    for (const index of disk(dentCenter, resolution, 2)) {
      dent[index] = 385;
    }
    expect(countRendered(runHydro(dent, resolution))).toBe(0);
  });

  it("rejects a crater on a peak and a ledge on a mountainside", () => {
    const peak = climateCellDirection(climateCellIndex(0, 8, 8, resolution), resolution);
    const crater = field(resolution, (dir) => {
      if (dir.y < -0.25) return -50;
      const ang = angularDistance(dir, peak);
      if (ang < 0.22) return 1100;
      if (ang < 0.48) return 1650;
      return 350 + Math.max(0, 800 * (1 - ang / 1.15));
    });
    expect(countRendered(runHydro(crater, resolution))).toBe(0);

    const ledge = field(resolution, (dir, index) => {
      if (dir.y < -0.3) return -40;
      const cell = cellXY(index, resolution);
      if (cell.face !== 0) return 180;
      const bench = cell.x >= 8 && cell.x <= 10 && cell.y >= 7 && cell.y <= 9;
      const floor = 250 + 8 * 720 - 220;
      if (bench) return floor;
      const ramp = 250 + cell.x * 720;
      const lip = cell.x === 7 && cell.y >= 6 && cell.y <= 10;
      if (lip) return Math.max(ramp, floor + 130);
      return ramp;
    });
    expect(countRendered(runHydro(ledge, resolution))).toBe(0);
  });

  it("rejects a pit whose floor is itself a slope", () => {
    const tilted = field(resolution, (dir, index) => {
      if (dir.y < -0.3) return -40;
      const cell = cellXY(index, resolution);
      if (cell.face !== 0) return 900;
      const inside = cell.x >= 6 && cell.x <= 9 && cell.y >= 6 && cell.y <= 9;
      // 900 m of tilt across one cell, walls held above the high side.
      if (inside) return 200 + cell.x * 900;
      return 200 + 9 * 900 + 400;
    });
    expect(countRendered(runHydro(tilted, resolution))).toBe(0);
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

  it("keeps rivers on the rendered bed and lakes on gentle floors", () => {
    const planet = createPlanet(params);
    const grid = hydrologyBake(params).grid;
    let rivers = 0;
    for (let index = 0; index < grid.count; index++) {
      const dir = climateCellDirection(index, grid.resolution);
      const sample = planet.sample(dir);
      if (!Number.isFinite(sample.waterLevel) || !(sample.waterLevel > sample.height + 0.2)) {
        continue;
      }
      const gap = sample.waterLevel - sample.height;
      if (sample.lakeMask > 0) {
        // A shallow layer on the basin floor, not the tectonic spill and
        // not a sheet up the mountainside.
        expect(gap).toBeGreaterThan(1);
        expect(gap).toBeLessThanOrEqual(4 + 1e-3);
        expect(sample.height).toBeGreaterThan(params.seaLevel);
        expect(sample.lakeLevel).toBeGreaterThan(params.seaLevel + 1);
      } else {
        // The skin is `min(4, max(depth, 1.5) * 0.2)` meters, not the
        // kilometer gap between the tectonic thalweg and the detail noise.
        expect(gap).toBeGreaterThanOrEqual(0.3 - 1e-4);
        expect(gap).toBeLessThanOrEqual(4 + 1e-4);
        const nudged = planet.sample({
          x: dir.x + 0.0015,
          y: dir.y - 0.0008,
          z: dir.z + 0.0012,
        });
        if (
          nudged.lakeMask === 0 &&
          Number.isFinite(nudged.waterLevel) &&
          nudged.waterLevel > nudged.height + 0.2
        ) {
          const nudgedGap = nudged.waterLevel - nudged.height;
          expect(nudgedGap).toBeGreaterThanOrEqual(0.3 - 1e-4);
          expect(nudgedGap).toBeLessThanOrEqual(4 + 1e-4);
        }
        rivers += 1;
      }
    }
    expect(rivers).toBeGreaterThan(0);
    let floors = 0;
    for (let index = 0; index < grid.count; index++) {
      if (!grid.renderLake[index]) continue;
      const sample = planet.sample(gnomonicCellDirection(index, grid.resolution));
      if (sample.lakeMask < 1 || !Number.isFinite(sample.waterLevel)) continue;
      const gap = sample.waterLevel - sample.height;
      expect(gap).toBeGreaterThan(1);
      expect(gap).toBeLessThanOrEqual(4 + 1e-3);
      expect(sample.height).toBeGreaterThan(params.seaLevel);
      floors += 1;
    }
    expect(floors).toBeGreaterThan(0);
    const again = planet.sample(climateCellDirection(0, grid.resolution));
    expect(planet.sample(climateCellDirection(0, grid.resolution))).toEqual(again);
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

/** Direction whose cube-face cell is `index`. Sampling uses this projection. */
function gnomonicCellDirection(index: number, resolution: number): Vec3 {
  const perFace = resolution * resolution;
  const face = Math.floor(index / perFace);
  const local = index - face * perFace;
  const y = Math.floor(local / resolution);
  const x = local % resolution;
  const u = -1 + ((x + 0.5) * 2) / resolution;
  const v = -1 + ((y + 0.5) * 2) / resolution;
  const cube = cubeFacePoint(face, u, v);
  const length = Math.hypot(cube.x, cube.y, cube.z) || 1;
  return { x: cube.x / length, y: cube.y / length, z: cube.z / length };
}

function cellXY(index: number, resolution: number): { face: number; x: number; y: number } {
  const perFace = resolution * resolution;
  const face = Math.floor(index / perFace);
  const local = index - face * perFace;
  return { face, x: local % resolution, y: Math.floor(local / resolution) };
}

function field(resolution: number, shape: (dir: Vec3, index: number) => number): Float32Array {
  const count = climateCellCount(resolution);
  const height = new Float32Array(count);
  for (let index = 0; index < count; index++) {
    height[index] = shape(climateCellDirection(index, resolution), index);
  }
  return height;
}

function runHydro(height: Float32Array, resolution: number): HydroGrid {
  const count = height.length;
  const rainfall = new Float32Array(count);
  const temperature = new Float32Array(count);
  const moisture = new Float32Array(count);
  rainfall.fill(0.4);
  temperature.fill(12);
  moisture.fill(0.5);
  return simulateHydrology({
    resolution,
    height,
    rainfall,
    temperature,
    moisture,
    seaLevel: 0,
    radius: 50_000,
    riverDensity: 0,
    rainfallScale: 1,
    lakeSizeThreshold: 0,
    carvingStrength: 0,
    glacierExtent: 0,
  });
}

function countRendered(grid: HydroGrid): number {
  let count = 0;
  for (let index = 0; index < grid.renderLake.length; index++) {
    if (grid.renderLake[index]) count += 1;
  }
  return count;
}

function disk(center: number, resolution: number, radius: number): number[] {
  const neighbors = hydroNeighbors(resolution);
  const dist = new Int16Array(climateCellCount(resolution));
  dist.fill(-1);
  const queue = [center];
  dist[center] = 0;
  const cells = [center];
  let head = 0;
  while (head < queue.length) {
    const index = queue[head] ?? 0;
    head += 1;
    const here = dist[index] ?? 0;
    if (here >= radius) continue;
    const base = index * HYDRO_NEIGHBOR_SLOTS;
    for (let slot = 0; slot < HYDRO_NEIGHBOR_SLOTS; slot++) {
      const next = neighbors[base + slot] ?? -1;
      if (next < 0 || dist[next] >= 0) continue;
      dist[next] = here + 1;
      cells.push(next);
      queue.push(next);
    }
  }
  return cells;
}
