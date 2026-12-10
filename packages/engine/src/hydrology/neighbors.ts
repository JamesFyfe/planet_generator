import { cellAtDirection, climateCellCount, climateCellIndex } from "../climate/grid";
import { cubeFacePoint } from "../cubeSphere";

/**
 * Eight neighbors in UV order: E, W, N, S, NE, NW, SE, SW.
 * Diagonals are last so a test can require the four edge steps to be symmetric
 * even where a corner diagonal collapses onto one of them.
 */
const D8: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
];

export const HYDRO_NEIGHBOR_SLOTS = D8.length;

const CACHE = new Map<number, Int32Array>();

/**
 * D8 adjacency on the cubemap.
 * Stepping off an edge rebuilds the neighbor from the extrapolated cube point,
 * which lands on the adjacent face. A corner step is the same idea with both
 * axes outside the face: three faces meet there, and the diagonal maps onto
 * one of the other two corner cells rather than a fourth face. Callers drop
 * duplicates, because that diagonal can coincide with an edge neighbor.
 */
export function hydroNeighbors(resolution: number): Int32Array {
  const cached = CACHE.get(resolution);
  if (cached) return cached;
  if (!Number.isInteger(resolution) || resolution < 2) {
    throw new Error("hydrology resolution must be an integer >= 2");
  }
  const count = climateCellCount(resolution);
  const neighbors = new Int32Array(count * HYDRO_NEIGHBOR_SLOTS);
  neighbors.fill(-1);
  for (let index = 0; index < count; index++) {
    const perFace = resolution * resolution;
    const face = Math.floor(index / perFace);
    const local = index - face * perFace;
    const y = Math.floor(local / resolution);
    const x = local - y * resolution;
    const base = index * HYDRO_NEIGHBOR_SLOTS;
    for (let slot = 0; slot < D8.length; slot++) {
      const step = D8[slot];
      if (!step) continue;
      const next = neighborCell(face, x, y, step[0], step[1], resolution);
      if (next < 0 || next === index) continue;
      let duplicate = false;
      for (let previous = 0; previous < slot; previous++) {
        if (neighbors[base + previous] === next) duplicate = true;
      }
      if (duplicate) continue;
      neighbors[base + slot] = next;
    }
  }
  CACHE.set(resolution, neighbors);
  return neighbors;
}

function neighborCell(
  face: number,
  x: number,
  y: number,
  du: number,
  dv: number,
  resolution: number,
): number {
  const step = 2 / resolution;
  const u = -1 + ((x + 0.5) * 2) / resolution + du * step;
  const v = -1 + ((y + 0.5) * 2) / resolution + dv * step;
  if (u >= -1 && u <= 1 && v >= -1 && v <= 1) {
    const nx = clampIndex(Math.floor(((u + 1) / 2) * resolution), resolution);
    const ny = clampIndex(Math.floor(((v + 1) / 2) * resolution), resolution);
    return climateCellIndex(face, nx, ny, resolution);
  }
  // Outside the face the cube point is not normalized. The dominant axis is
  // the face the step landed on, including the corner where two axes tie.
  return cellAtDirection(cubeFacePoint(face, u, v), resolution);
}

function clampIndex(value: number, resolution: number): number {
  if (value < 0) return 0;
  if (value >= resolution) return resolution - 1;
  return value;
}
