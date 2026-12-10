import type { Vec3 } from "@planet/engine";

/** Grain is 90 m and the macro tile is 4500 m. 90 divides 4500. */
export const TERRAIN_TEXTURE_PERIOD = 4_500;

/** Salt cracks are 13 m and 29 m. Both divide 13 * 29. */
export const SALT_TEXTURE_PERIOD = 13 * 29;

/**
 * Chunk origin minus the camera, both in float64.
 * The result is what the mesh matrix stores. Subtracting after a float32
 * cast of a planet-scale position quantizes a 1 m step.
 */
export function floatingOriginOffset(origin: Vec3, cameraWorld: Vec3): Vec3 {
  return {
    x: origin.x - cameraWorld.x,
    y: origin.y - cameraWorld.y,
    z: origin.z - cameraWorld.z,
  };
}

/** Remainder in `[0, period)`. Negative coordinates wrap the same way. */
export function wrapCamera(camera: Vec3, period: number): Vec3 {
  return {
    x: wrap(camera.x, period),
    y: wrap(camera.y, period),
    z: wrap(camera.z, period),
  };
}

function wrap(value: number, period: number): number {
  if (!Number.isFinite(value) || !(period > 0)) return 0;
  const mod = value % period;
  return mod < 0 ? mod + period : mod;
}
