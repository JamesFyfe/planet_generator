import { describe, expect, it } from "vitest";
import {
  SALT_TEXTURE_PERIOD,
  TERRAIN_TEXTURE_PERIOD,
  floatingOriginOffset,
  wrapCamera,
} from "./origin";

describe("floating origin", () => {
  it("keeps a 1 cm step exact on a 500 km planet", () => {
    const origin = { x: 500_000, y: 12, z: -40 };
    const base = 500_000;
    let previous = floatingOriginOffset(origin, { x: base, y: 0, z: 0 });
    let stuck = 0;
    let quantized = Math.fround(base);
    for (let step = 1; step <= 100; step++) {
      const camera = { x: base + step * 0.01, y: 0, z: 0 };
      const offset = floatingOriginOffset(origin, camera);
      expect(offset.x - previous.x).toBeCloseTo(-0.01, 8);
      previous = offset;
      const rounded = Math.fround(camera.x);
      if (rounded === quantized) stuck += 1;
      quantized = rounded;
    }
    expect(stuck).toBeGreaterThan(0);
  });

  it("wraps the texture phase so the grain period stays an integer", () => {
    const camera = { x: 500_123.456, y: -80.25, z: 12_000 };
    const local = { x: 12.25, y: -3.5, z: 0.8 };
    const grain = wrapCamera(camera, TERRAIN_TEXTURE_PERIOD);
    const salt = wrapCamera(camera, SALT_TEXTURE_PERIOD);
    for (const axis of ["x", "y", "z"] as const) {
      const full = (local[axis] + camera[axis]) / 90;
      const wrapped = (local[axis] + grain[axis]) / 90;
      expect(Math.abs(full - wrapped - Math.round(full - wrapped))).toBeLessThan(1e-8);
      const saltFull = (local[axis] + camera[axis]) / 13;
      const saltWrapped = (local[axis] + salt[axis]) / 13;
      expect(Math.abs(saltFull - saltWrapped - Math.round(saltFull - saltWrapped))).toBeLessThan(
        1e-8,
      );
    }
    expect(Math.hypot(grain.x, grain.y, grain.z)).toBeLessThan(TERRAIN_TEXTURE_PERIOD * 2);
  });
});
