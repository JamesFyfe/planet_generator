import { describe, expect, it } from "vitest";
import { CHUNK_GRID_SIZE, buildChunk, chunkGridStepMeters, chunkVertexDirection } from "./chunk";
import type { ChunkRequest } from "./chunk";
import { climateCellDirection } from "./climate/grid";
import { cubeFacePoint } from "./cubeSphere";
import { createPlanet } from "./planet";
import { defaultPlanetParams } from "./params";
import { hydrologyBake } from "./hydrology/bake";
import { queryGround, queryGroundHeight } from "./ground";
import { EYE_HEIGHT, SWIM_EYE, WADE_DEPTH, landBody, stepBody } from "./locomotion";
import type { BodyInput } from "./locomotion";
import type { Vec3 } from "./noise/domainWarp";
import { length, scale } from "./vec3";

const planet = createPlanet(defaultPlanetParams());

const walk: BodyInput = {
  forward: 1,
  strafe: 0,
  jump: false,
  sprint: false,
  lookYaw: 0,
  lookPitch: 0,
  dt: 1 / 30,
};

describe("ground query", () => {
  it("matches the height stored on chunk vertices at several LODs", () => {
    const requests: ChunkRequest[] = [
      { face: 0, lod: 0, x: 0, y: 0 },
      { face: 2, lod: 5, x: 3, y: 4 },
      { face: 4, lod: 9, x: 11, y: 6 },
      { face: 1, lod: 12, x: 80, y: 40 },
    ];
    for (const request of requests) {
      const chunk = buildChunk(planet.params, request);
      const step = chunkGridStepMeters(planet.params, request);
      const grid = CHUNK_GRID_SIZE;
      for (let index = 0; index < grid * grid; index += 17) {
        const dir = chunkVertexDirection(request, index);
        const height = queryGroundHeight(planet, dir, step);
        expect(chunk.height[index]).toBe(Math.fround(height));
      }
      const center = ((grid - 1) / 2) * grid + (grid - 1) / 2;
      const centerDir = chunkVertexDirection(request, center);
      const full = queryGround(planet, centerDir);
      expect(full.terrainHeight).toBeCloseTo(planet.sample(centerDir).height, 8);
      if (request.lod >= 9) {
        expect(Math.abs(full.terrainHeight - (chunk.height[center] ?? 0))).toBeLessThan(0.05);
      }
    }
  });

  it("uses sea level and inland water from the same sample the mesh draws", () => {
    const bake = hydrologyBake(planet.params);
    let ocean = false;
    let lake = false;
    let river = false;
    for (let index = 0; index < bake.grid.count; index++) {
      const dir = climateCellDirection(index, bake.resolution);
      if (!ocean && bake.grid.ocean[index]) {
        const sample = planet.sample(dir);
        if (sample.seaRelativeHeight < -5) {
          const hit = queryGround(planet, dir);
          expect(hit.waterHeight).toBeCloseTo(planet.params.seaLevel, 6);
          expect(hit.waterRadius).toBeCloseTo(planet.params.radius + planet.params.seaLevel, 6);
          expect(hit.waterDepth).toBeGreaterThan(5);
          ocean = true;
        }
      }
      if (!lake && bake.grid.renderLake[index]) {
        // The bake stores this cell. Sampling has to use the same cube
        // projection the mesh uses; the spherified center can fall next door.
        const at = cellDirection(index, bake.resolution);
        const sample = planet.sample(at);
        if (Number.isFinite(sample.waterLevel) && sample.waterLevel > sample.height + 0.2) {
          const hit = queryGround(planet, at);
          expect(hit.waterHeight).toBeCloseTo(sample.waterLevel, 4);
          expect(hit.waterDepth).toBeCloseTo(sample.waterLevel - sample.height, 4);
          lake = true;
        }
      }
      if (!river && (bake.grid.width[index] ?? 0) > 30 && !bake.grid.renderLake[index]) {
        const sample = planet.sample(dir);
        if (
          sample.seaRelativeHeight > 1 &&
          Number.isFinite(sample.waterLevel) &&
          sample.waterLevel > sample.height + 0.2
        ) {
          const hit = queryGround(planet, dir);
          expect(hit.waterHeight).toBeCloseTo(sample.waterLevel, 4);
          river = true;
        }
      }
      if (ocean && lake && river) break;
    }
    expect(ocean).toBe(true);
    expect(lake).toBe(true);
    expect(river).toBe(true);
  });

  it("keeps a walked body on the sampled surface", () => {
    let start: Vec3 | null = null;
    for (let i = 0; i < 64 && !start; i++) {
      const theta = (i / 64) * Math.PI * 2;
      const dir = { x: Math.cos(theta), y: 0.15, z: Math.sin(theta) };
      const hit = queryGround(planet, dir);
      if (
        hit.waterDepth < 0.2 &&
        hit.slope < 0.4 &&
        hit.terrainHeight > planet.params.seaLevel + 30
      ) {
        start = hit.direction;
      }
    }
    expect(start).not.toBeNull();
    if (!start) return;
    const ground = queryGround(planet, start);
    let state = landBody(
      scale(start, ground.terrainRadius + 8),
      { x: -start.z, y: 0, z: start.x },
      ground,
    );
    const groundAt = (dir: Vec3) => queryGround(planet, dir);
    for (let step = 0; step < 90; step++) {
      state = stepBody(state, walk, groundAt);
      const up = {
        x: state.position.x,
        y: state.position.y,
        z: state.position.z,
      };
      const hit = queryGround(planet, up);
      const radius = length(state.position);
      if (hit.waterRadius !== null && hit.waterDepth > WADE_DEPTH) {
        expect(radius).toBeGreaterThanOrEqual(hit.waterRadius + SWIM_EYE - 0.05);
      } else {
        expect(radius).toBeGreaterThanOrEqual(hit.terrainRadius + EYE_HEIGHT - 0.05);
      }
      expect(Number.isFinite(radius)).toBe(true);
    }
    expect(length(state.position)).toBeGreaterThan(planet.params.radius * 0.5);
  });
});

function cellDirection(index: number, resolution: number): Vec3 {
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
