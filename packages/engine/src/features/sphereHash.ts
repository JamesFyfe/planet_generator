import type { Vec3 } from "../noise/domainWarp";
import { dot } from "../vec3";
import type { FeatureIndex, FeatureStamp } from "./layer";

const FINE_RESOLUTION = 64;
const COARSE_RESOLUTION = 16;
const FINE_CELL = 2 / FINE_RESOLUTION;
const COARSE_CELL = 2 / COARSE_RESOLUTION;
/**
 * A stamp whose cartesian neighborhood is wider than this goes on the coarse
 * grid. The fine grid stays a few cells wide so a point query reads a handful
 * of buckets instead of walking a planet-scale cap.
 */
const FINE_REACH_MAX = 4;

interface StampGrid<T extends FeatureStamp> {
  readonly resolution: number;
  readonly cell: number;
  readonly stamps: T[];
  readonly buckets: Map<number, T[]>;
}

function cellOf(value: number, resolution: number): number {
  const scaled = (value + 1) * 0.5 * resolution;
  if (scaled <= 0) return 0;
  if (scaled >= resolution) return resolution - 1;
  return Math.floor(scaled);
}

function pack(resolution: number, x: number, y: number, z: number): number {
  return (x * resolution + y) * resolution + z;
}

/** Chord length on the unit sphere for a great-circle angle. */
function chord(angle: number): number {
  const safe = Math.min(Math.max(angle, 0), Math.PI);
  return 2 * Math.sin(safe * 0.5);
}

function angleWithin(a: Vec3, b: Vec3, limit: number): boolean {
  if (limit >= Math.PI) return true;
  // A hair of slack so a stamp that lands on the cap boundary is not dropped
  // by acos/cos disagreement.
  const widened = Math.min(limit + 1e-5, Math.PI);
  return dot(a, b) >= Math.cos(widened) - 1e-12;
}

function boxTouches(
  stamp: Vec3,
  x: number,
  y: number,
  z: number,
  cell: number,
  limit2: number,
): boolean {
  const minX = x * cell - 1;
  const minY = y * cell - 1;
  const minZ = z * cell - 1;
  const qx = stamp.x < minX ? minX : stamp.x > minX + cell ? minX + cell : stamp.x;
  const qy = stamp.y < minY ? minY : stamp.y > minY + cell ? minY + cell : stamp.y;
  const qz = stamp.z < minZ ? minZ : stamp.z > minZ + cell ? minZ + cell : stamp.z;
  const dx = stamp.x - qx;
  const dy = stamp.y - qy;
  const dz = stamp.z - qz;
  return dx * dx + dy * dy + dz * dz <= limit2;
}

function insert<T extends FeatureStamp>(grid: StampGrid<T>, stamp: T): void {
  // One extra cell so a sample that falls on a bucket face still meets the stamp.
  const limit = chord(stamp.influence) + grid.cell * Math.sqrt(3);
  const limit2 = limit * limit;
  const reach = Math.min(grid.resolution, Math.ceil(stamp.influence / grid.cell) + 2);
  const cx = cellOf(stamp.direction.x, grid.resolution);
  const cy = cellOf(stamp.direction.y, grid.resolution);
  const cz = cellOf(stamp.direction.z, grid.resolution);
  for (let dx = -reach; dx <= reach; dx++) {
    const x = cx + dx;
    if (x < 0 || x >= grid.resolution) continue;
    for (let dy = -reach; dy <= reach; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= grid.resolution) continue;
      for (let dz = -reach; dz <= reach; dz++) {
        const z = cz + dz;
        if (z < 0 || z >= grid.resolution) continue;
        if (!boxTouches(stamp.direction, x, y, z, grid.cell, limit2)) continue;
        const key = pack(grid.resolution, x, y, z);
        const list = grid.buckets.get(key);
        if (list) list.push(stamp);
        else grid.buckets.set(key, [stamp]);
      }
    }
  }
}

function pushUnique<T extends FeatureStamp>(
  stamp: T,
  minInfluence: number,
  seen: Uint32Array,
  epoch: number,
  out: T[],
): void {
  if (stamp.influence < minInfluence) return;
  if (seen[stamp.id] === epoch) return;
  seen[stamp.id] = epoch;
  out.push(stamp);
}

function gather<T extends FeatureStamp>(
  grid: StampGrid<T>,
  direction: Vec3,
  angularRadius: number,
  minInfluence: number,
  seen: Uint32Array,
  epoch: number,
  out: T[],
): void {
  if (grid.stamps.length === 0) return;
  const reach = Math.min(grid.resolution, Math.ceil(angularRadius / grid.cell) + 2);
  const span = reach * 2 + 1;
  // A coarse cap touches more buckets than there are stamps. Scanning the
  // short list is cheaper and still exact.
  if (span * span * span > grid.stamps.length * 2) {
    for (const stamp of grid.stamps) {
      if (stamp.influence < minInfluence) continue;
      if (!angleWithin(direction, stamp.direction, angularRadius + stamp.influence)) continue;
      pushUnique(stamp, minInfluence, seen, epoch, out);
    }
    return;
  }
  const cx = cellOf(direction.x, grid.resolution);
  const cy = cellOf(direction.y, grid.resolution);
  const cz = cellOf(direction.z, grid.resolution);
  for (let dx = -reach; dx <= reach; dx++) {
    const x = cx + dx;
    if (x < 0 || x >= grid.resolution) continue;
    for (let dy = -reach; dy <= reach; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= grid.resolution) continue;
      for (let dz = -reach; dz <= reach; dz++) {
        const z = cz + dz;
        if (z < 0 || z >= grid.resolution) continue;
        const list = grid.buckets.get(pack(grid.resolution, x, y, z));
        if (!list) continue;
        for (const stamp of list) {
          if (stamp.influence < minInfluence) continue;
          if (!angleWithin(direction, stamp.direction, angularRadius + stamp.influence)) continue;
          pushUnique(stamp, minInfluence, seen, epoch, out);
        }
      }
    }
  }
}

function emptyGrid<T extends FeatureStamp>(resolution: number, cell: number): StampGrid<T> {
  return { resolution, cell, stamps: [], buckets: new Map() };
}

/**
 * Two-level hash of unit-sphere directions.
 * Small stamps live in fine buckets. Wide stamps live in coarse buckets, so a
 * chunk query does not walk every fine cell those disks would paint.
 * A stamp wider than a hemisphere is kept on a short list every query reads.
 */
export function createSphereHash<T extends FeatureStamp>(stamps: readonly T[]): FeatureIndex {
  let maxId = 0;
  for (const stamp of stamps) maxId = Math.max(maxId, stamp.id);
  const seen = new Uint32Array(maxId + 1);
  let epoch = 1;
  const fine = emptyGrid<T>(FINE_RESOLUTION, FINE_CELL);
  const coarse = emptyGrid<T>(COARSE_RESOLUTION, COARSE_CELL);
  const global: T[] = [];

  for (const stamp of stamps) {
    if (!(stamp.influence > 0)) continue;
    if (stamp.influence >= Math.PI * 0.95) {
      global.push(stamp);
      continue;
    }
    const fineReach = Math.ceil(stamp.influence / FINE_CELL) + 2;
    const grid = fineReach > FINE_REACH_MAX ? coarse : fine;
    grid.stamps.push(stamp);
    insert(grid, stamp);
  }

  return {
    stamps,
    query(direction: Vec3, angularRadius: number, minInfluence = 0): readonly T[] {
      const out: T[] = [];
      const token = epoch;
      for (const stamp of global) {
        if (!angleWithin(direction, stamp.direction, angularRadius + stamp.influence)) continue;
        pushUnique(stamp, minInfluence, seen, token, out);
      }
      gather(coarse, direction, angularRadius, minInfluence, seen, token, out);
      gather(fine, direction, angularRadius, minInfluence, seen, token, out);
      epoch += 1;
      if (epoch === 0xffffffff) {
        seen.fill(0);
        epoch = 1;
      }
      return out;
    },
  };
}
