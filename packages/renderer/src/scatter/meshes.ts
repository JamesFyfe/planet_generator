import {
  SCATTER_FAMILY_CONIFER,
  SCATTER_FAMILY_COUNT,
  SCATTER_FAMILY_GRASS,
  SCATTER_FAMILY_ROCK,
  SCATTER_FAMILY_SAVANNA,
  SCATTER_FAMILY_SCRUB,
  SCATTER_FAMILY_SHRUB,
  SCATTER_FAMILY_TUNDRA,
  SCATTER_VARIANT_COUNT,
} from "@planet/engine";
import { BufferAttribute, BufferGeometry } from "three";

export interface FamilyMetric {
  height: number;
  width: number;
  sway: number;
}

/** Billboard size in meters, and how hard the wind bends the crown. */
export const FAMILY_METRICS: readonly FamilyMetric[] = [
  { height: 7.2, width: 5.2, sway: 0.16 },
  { height: 10.2, width: 4.4, sway: 0.12 },
  { height: 5.8, width: 6.6, sway: 0.18 },
  { height: 1.15, width: 1.7, sway: 0.34 },
  { height: 1.4, width: 1.55, sway: 0.3 },
  { height: 0.5, width: 0.95, sway: 0.2 },
  { height: 0.55, width: 0.42, sway: 1.05 },
  { height: 1.2, width: 1.35, sway: 0 },
];

const LOD_COUNT = 3;

class Draft {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly indices: number[] = [];

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
    const index = this.positions.length / 3;
    const length = Math.hypot(nx, ny, nz) || 1;
    this.positions.push(x, y, z);
    this.normals.push(nx / length, ny / length, nz / length);
    return index;
  }

  tri(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  geometry(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(this.positions), 3));
    geometry.setAttribute("normal", new BufferAttribute(new Float32Array(this.normals), 3));
    geometry.setIndex(this.indices);
    return geometry;
  }
}

function addCylinder(
  draft: Draft,
  y0: number,
  y1: number,
  r0: number,
  r1: number,
  sides: number,
): void {
  const bottom: number[] = [];
  const top: number[] = [];
  for (let side = 0; side < sides; side += 1) {
    const angle = (side / sides) * Math.PI * 2;
    const nx = Math.cos(angle);
    const nz = Math.sin(angle);
    bottom.push(draft.vertex(nx * r0, y0, nz * r0, nx, 0.15, nz));
    top.push(draft.vertex(nx * r1, y1, nz * r1, nx, 0.15, nz));
  }
  for (let side = 0; side < sides; side += 1) {
    const next = (side + 1) % sides;
    const b0 = bottom[side] ?? 0;
    const b1 = bottom[next] ?? 0;
    const t0 = top[side] ?? 0;
    const t1 = top[next] ?? 0;
    draft.tri(b0, t1, b1);
    draft.tri(b0, t0, t1);
  }
}

function addCone(draft: Draft, y0: number, y1: number, radius: number, sides: number): void {
  const apex = draft.vertex(0, y1, 0, 0, 1, 0);
  const ring: number[] = [];
  for (let side = 0; side < sides; side += 1) {
    const angle = (side / sides) * Math.PI * 2;
    const nx = Math.cos(angle);
    const nz = Math.sin(angle);
    ring.push(draft.vertex(nx * radius, y0, nz * radius, nx, 0.45, nz));
  }
  for (let side = 0; side < sides; side += 1) {
    const next = (side + 1) % sides;
    draft.tri(apex, ring[next] ?? 0, ring[side] ?? 0);
  }
}

function addSphere(
  draft: Draft,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
  seg: number,
  rings: number,
): void {
  const grid: number[] = [];
  for (let y = 0; y <= rings; y += 1) {
    const phi = (y / rings) * Math.PI;
    for (let x = 0; x <= seg; x += 1) {
      const theta = (x / seg) * Math.PI * 2;
      const nx = Math.sin(phi) * Math.cos(theta);
      const ny = Math.cos(phi);
      const nz = Math.sin(phi) * Math.sin(theta);
      grid.push(draft.vertex(cx + nx * rx, cy + ny * ry, cz + nz * rz, nx, ny, nz));
    }
  }
  const row = seg + 1;
  const base = grid[0] ?? 0;
  for (let y = 0; y < rings; y += 1) {
    for (let x = 0; x < seg; x += 1) {
      const a = base + y * row + x;
      const b = a + row;
      draft.tri(a, b, a + 1);
      draft.tri(a + 1, b, b + 1);
    }
  }
}

function addBlade(draft: Draft, yaw: number, height: number, lean: number): void {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const width = 0.035;
  const tipX = c * lean;
  const tipZ = s * lean;
  const left = draft.vertex(-s * width, 0, c * width, -s, 0, c);
  const right = draft.vertex(s * width, 0, -c * width, s, 0, -c);
  const tip = draft.vertex(tipX, height, tipZ, tipX, height, tipZ);
  draft.tri(left, right, tip);
  draft.tri(right, left, tip);
}

function addRock(draft: Draft, variant: number): void {
  const rx = variant === 0 ? 0.72 : 0.48;
  const ry = variant === 0 ? 0.55 : 0.78;
  const rz = variant === 0 ? 0.5 : 0.66;
  const top = draft.vertex(0.05, ry, 0, 0, 1, 0);
  const bottom = draft.vertex(0, 0.02, 0, 0, -1, 0);
  const ring: number[] = [];
  const sides = 5;
  for (let side = 0; side < sides; side += 1) {
    const angle = (side / sides) * Math.PI * 2 + variant * 0.4;
    const nx = Math.cos(angle);
    const nz = Math.sin(angle);
    const lift = 0.22 + (side % 2) * 0.12;
    ring.push(draft.vertex(nx * rx, ry * lift, nz * rz, nx, 0.2, nz));
  }
  for (let side = 0; side < sides; side += 1) {
    const next = (side + 1) % sides;
    draft.tri(top, ring[next] ?? 0, ring[side] ?? 0);
    draft.tri(bottom, ring[side] ?? 0, ring[next] ?? 0);
  }
}

function addBillboard(draft: Draft): void {
  const a = draft.vertex(-0.5, 0, 0, 0, 0, 1);
  const b = draft.vertex(0.5, 0, 0, 0, 0, 1);
  const c = draft.vertex(0.5, 1, 0, 0, 0, 1);
  const d = draft.vertex(-0.5, 1, 0, 0, 0, 1);
  draft.tri(a, b, c);
  draft.tri(a, c, d);
  draft.tri(a, c, b);
  draft.tri(a, d, c);
}

function build(family: number, variant: number, lod: number): BufferGeometry {
  const draft = new Draft();
  if (lod === 2) {
    addBillboard(draft);
    return draft.geometry();
  }
  const tall = variant === 0 ? 1 : 1.18;
  const wide = variant === 0 ? 1 : 0.82;
  if (family === SCATTER_FAMILY_CONIFER) {
    addCylinder(draft, 0, 2.4 * tall, 0.16, 0.08, 6);
    if (lod === 0) {
      addCone(draft, 1.3, 4.2 * tall, 1.7 * wide, 7);
      addCone(draft, 2.8, 6.4 * tall, 1.25 * wide, 7);
      addCone(draft, 4.6, 9.2 * tall, 0.72 * wide, 6);
    } else {
      addCone(draft, 1.6, 8.4 * tall, 1.8 * wide, 6);
    }
  } else if (family === SCATTER_FAMILY_SAVANNA) {
    addCylinder(draft, 0, 3.6 * tall, 0.1, 0.06, 5);
    addSphere(draft, 0.2, 4.1 * tall, 0, 2.4 * wide, 0.55, 2.1 * wide, 7, 4);
    if (lod === 0) addSphere(draft, -1.1, 3.7 * tall, 0.4, 1.3, 0.4, 1.1, 6, 3);
  } else if (family === SCATTER_FAMILY_SCRUB || family === SCATTER_FAMILY_TUNDRA) {
    const h = family === SCATTER_FAMILY_TUNDRA ? 0.28 : 0.55;
    addSphere(draft, 0, h, 0, 0.7 * wide, h, 0.55, 6, 3);
    if (lod === 0) {
      addSphere(draft, 0.45, h * 0.7, 0.2, 0.4, h * 0.6, 0.35, 5, 3);
      addSphere(draft, -0.35, h * 0.55, -0.15, 0.32, h * 0.5, 0.3, 5, 3);
    }
  } else if (family === SCATTER_FAMILY_SHRUB) {
    addSphere(draft, 0, 0.55, 0, 0.55 * wide, 0.5 * tall, 0.48, 6, 3);
    if (lod === 0) addSphere(draft, 0.38, 0.42, 0.12, 0.36, 0.32, 0.3, 5, 3);
  } else if (family === SCATTER_FAMILY_GRASS) {
    const blades = lod === 0 ? 5 : 2;
    for (let blade = 0; blade < blades; blade += 1) {
      addBlade(draft, (blade / blades) * Math.PI, 0.42 + (blade % 2) * 0.12, 0.08 + blade * 0.02);
    }
  } else if (family === SCATTER_FAMILY_ROCK) {
    addRock(draft, variant);
  } else {
    addCylinder(draft, 0, 2.5 * tall, 0.18 * wide, 0.1, 6);
    addSphere(
      draft,
      0,
      3.5 * tall,
      0,
      1.55 * wide,
      1.35 * tall,
      1.45,
      lod === 0 ? 7 : 5,
      lod === 0 ? 4 : 3,
    );
    if (lod === 0) addSphere(draft, 0.7, 4.3 * tall, 0.3, 1.05, 0.9, 0.95, 6, 3);
  }
  return draft.geometry();
}

/** One geometry per family, variant, and LOD. Billboards ignore the variant. */
export function createScatterGeometries(): BufferGeometry[] {
  const geometries: BufferGeometry[] = [];
  for (let family = 0; family < SCATTER_FAMILY_COUNT; family += 1) {
    for (let variant = 0; variant < SCATTER_VARIANT_COUNT; variant += 1) {
      for (let lod = 0; lod < LOD_COUNT; lod += 1) {
        geometries.push(build(family, lod === 2 ? 0 : variant, lod));
      }
    }
  }
  return geometries;
}

export function scatterGeometryIndex(family: number, variant: number, lod: number): number {
  const safeVariant = lod === 2 ? 0 : variant;
  return (family * SCATTER_VARIANT_COUNT + safeVariant) * LOD_COUNT + lod;
}

export const SCATTER_LOD_COUNT = LOD_COUNT;
