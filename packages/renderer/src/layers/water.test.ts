import { describe, expect, it } from "vitest";
import { buildInlandWaterGeometry, buildWaterGeometry } from "./water";

function lengthOf(x: number, y: number, z: number): number {
  return Math.hypot(x, y, z);
}

describe("water geometry", () => {
  it("stays chunk-local and sits on the sea-level sphere", () => {
    const radius = 50_000;
    const seaLevel = 120;
    const grid = 3;
    const origin = { x: radius, y: 0, z: 0 };
    const positions = new Float32Array(grid * grid * 3);
    const seaRelativeHeight = new Float32Array(grid * grid);
    for (let j = 0; j < grid; j++) {
      for (let i = 0; i < grid; i++) {
        const index = j * grid + i;
        const localX = (i - 1) * 30;
        const localY = -40;
        const localZ = (j - 1) * 25;
        positions[index * 3] = localX;
        positions[index * 3 + 1] = localY;
        positions[index * 3 + 2] = localZ;
        const radial = lengthOf(origin.x + localX, origin.y + localY, origin.z + localZ);
        seaRelativeHeight[index] = radial - radius - seaLevel;
      }
    }
    const water = buildWaterGeometry({
      positions,
      seaRelativeHeight,
      origin,
      gridSize: grid,
      planetRadius: radius,
      seaLevel,
    });
    expect(water).not.toBeNull();
    if (!water) return;
    const seaRadius = radius + seaLevel;
    let onSurface = 0;
    for (let index = 0; index < water.depth.length; index++) {
      const offset = index * 3;
      const localX = water.positions[offset] ?? 0;
      const localY = water.positions[offset + 1] ?? 0;
      const localZ = water.positions[offset + 2] ?? 0;
      const radial = lengthOf(localX + origin.x, localY + origin.y, localZ + origin.z);
      expect(lengthOf(localX, localY, localZ)).toBeLessThan(500);
      expect(radial).toBeLessThanOrEqual(seaRadius + 0.05);
      expect(radial).toBeGreaterThan(seaRadius - 2);
      if (Math.abs(radial - seaRadius) < 0.05) onSurface += 1;
    }
    expect(onSurface).toBeGreaterThanOrEqual(grid * grid);
  });

  it("skips a chunk that is entirely above sea level", () => {
    const grid = 2;
    const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 0, 10, 10, 0, 10]);
    const seaRelativeHeight = new Float32Array([80, 90, 70, 100]);
    expect(
      buildWaterGeometry({
        positions,
        seaRelativeHeight,
        origin: { x: 50_000, y: 0, z: 0 },
        gridSize: grid,
        planetRadius: 50_000,
        seaLevel: 0,
      }),
    ).toBeNull();
  });

  it("keeps a shoreline quad and is deterministic", () => {
    const grid = 2;
    const positions = new Float32Array(12);
    const seaRelativeHeight = new Float32Array([-30, 40, 20, 15]);
    const input = {
      positions,
      seaRelativeHeight,
      origin: { x: 10_000, y: 0, z: 0 },
      gridSize: grid,
      planetRadius: 10_000,
      seaLevel: 0,
    };
    const first = buildWaterGeometry(input);
    const second = buildWaterGeometry(input);
    expect(first).not.toBeNull();
    expect(second?.indices).toEqual(first?.indices);
    expect(second?.positions).toEqual(first?.positions);
    expect(first && Math.max(...first.depth)).toBeGreaterThan(0);
    expect(first && Math.min(...first.depth)).toBeLessThan(0);
  });
});

describe("inland water", () => {
  it("lays a lake flat above the bed and skips dry chunks", () => {
    const grid = 2;
    const radius = 20_000;
    const origin = { x: radius, y: 0, z: 0 };
    const positions = new Float32Array(grid * grid * 3);
    const seaRelativeHeight = new Float32Array([40, 40, 40, 40]);
    const waterLevel = new Float32Array([120, 120, 120, 120]);
    const built = buildInlandWaterGeometry({
      positions,
      seaRelativeHeight,
      waterLevel,
      origin,
      gridSize: grid,
      planetRadius: radius,
      seaLevel: 0,
    });
    expect(built).not.toBeNull();
    if (!built) return;
    const surface = radius + 120;
    const radial = Math.hypot(
      (built.positions[0] ?? 0) + origin.x,
      (built.positions[1] ?? 0) + origin.y,
      (built.positions[2] ?? 0) + origin.z,
    );
    expect(Math.abs(radial - surface)).toBeLessThan(1);
    expect(built.depth[0]).toBeCloseTo(80, 0);
    expect(
      buildInlandWaterGeometry({
        positions,
        seaRelativeHeight: new Float32Array([40, 40, 40, 80]),
        waterLevel: new Float32Array([120, 120, 120, Number.NaN]),
        origin,
        gridSize: grid,
        planetRadius: radius,
        seaLevel: 0,
      }),
    ).toBeNull();
    for (let index = 0; index < built.depth.length; index++) {
      const offset = index * 3;
      const placed = Math.hypot(
        (built.positions[offset] ?? 0) + origin.x,
        (built.positions[offset + 1] ?? 0) + origin.y,
        (built.positions[offset + 2] ?? 0) + origin.z,
      );
      expect(Math.abs(placed - surface)).toBeLessThan(1);
    }
    expect(
      buildInlandWaterGeometry({
        positions,
        seaRelativeHeight: new Float32Array([200, 200, 200, 200]),
        waterLevel: new Float32Array([120, 120, 120, 120]),
        origin,
        gridSize: grid,
        planetRadius: radius,
        seaLevel: 0,
      }),
    ).toBeNull();
  });

  it("does not stretch one sheet between two water levels", () => {
    const grid = 4;
    const radius = 20_000;
    const origin = { x: radius, y: 0, z: 0 };
    const positions = new Float32Array(grid * grid * 3);
    const seaRelativeHeight = new Float32Array(grid * grid).fill(10);
    const waterLevel = new Float32Array(grid * grid).fill(Number.NaN);
    // Two channels with a mixed quad between them. That quad must be dropped.
    waterLevel[0] = 200;
    waterLevel[1] = 200;
    waterLevel[4] = 200;
    waterLevel[5] = 200;
    waterLevel[2] = 40;
    waterLevel[3] = 40;
    waterLevel[6] = 40;
    waterLevel[7] = 40;
    const built = buildInlandWaterGeometry({
      positions,
      seaRelativeHeight,
      waterLevel,
      origin,
      gridSize: grid,
      planetRadius: radius,
      seaLevel: 0,
    });
    expect(built).not.toBeNull();
    if (!built) return;
    expect(built.indices.length).toBe(12);
    const radii = new Set<number>();
    for (let index = 0; index < built.depth.length; index++) {
      const offset = index * 3;
      const placed = Math.hypot(
        (built.positions[offset] ?? 0) + origin.x,
        (built.positions[offset + 1] ?? 0) + origin.y,
        (built.positions[offset + 2] ?? 0) + origin.z,
      );
      radii.add(Math.round(placed));
    }
    expect(radii.has(radius + 200)).toBe(true);
    expect(radii.has(radius + 40)).toBe(true);
    expect(radii.has(radius)).toBe(false);
  });

  it("keeps a channel that follows the bed down a slope", () => {
    const grid = 2;
    const radius = 20_000;
    const origin = { x: radius, y: 0, z: 0 };
    const positions = new Float32Array(grid * grid * 3);
    const seaRelativeHeight = new Float32Array([0, 0, 80, 80]);
    const waterLevel = new Float32Array([2, 2, 82, 82]);
    const built = buildInlandWaterGeometry({
      positions,
      seaRelativeHeight,
      waterLevel,
      origin,
      gridSize: grid,
      planetRadius: radius,
      seaLevel: 0,
    });
    expect(built).not.toBeNull();
    expect(built?.indices.length).toBe(6);
  });

  it("does not bridge a deep lake and a shallow channel", () => {
    const grid = 2;
    const radius = 20_000;
    const origin = { x: radius, y: 0, z: 0 };
    const positions = new Float32Array(grid * grid * 3);
    const seaRelativeHeight = new Float32Array([10, 10, 10, 10]);
    const waterLevel = new Float32Array([60, 60, 12, 12]);
    expect(
      buildInlandWaterGeometry({
        positions,
        seaRelativeHeight,
        waterLevel,
        origin,
        gridSize: grid,
        planetRadius: radius,
        seaLevel: 0,
      }),
    ).toBeNull();
  });
});
