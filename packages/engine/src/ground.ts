import type { Planet } from "./planet";
import { effectiveSeaLevel } from "./relief";
import { sampleDirection, surfaceFrame } from "./sample";
import type { PlanetSample } from "./sample";
import type { Vec3 } from "./noise/domainWarp";

/**
 * Water thinner than this is still the shore. The inland mesh uses the same
 * cutoff before it emits a quad, so wading starts where that surface exists.
 */
const WATER_EPS = 0.2;

export interface GroundHit {
  direction: Vec3;
  /** Meters of radial displacement. Same space as `Planet.sample.height`. */
  terrainHeight: number;
  /** Planet-centered radius of the solid surface, meters. */
  terrainRadius: number;
  /** Angle between the surface normal and the radial up direction, radians. */
  slope: number;
  normal: Vec3;
  biomeId: number;
  /** Meters of water above the terrain. 0 on dry ground. */
  waterDepth: number;
  /**
   * Absolute water surface in the same height space as `terrainHeight`.
   * Null when the ground is dry. Ocean uses sea level. Lakes and rivers use
   * `sample.waterLevel`, which is the height the inland water mesh draws.
   */
  waterHeight: number | null;
  /** Planet-centered radius of the water surface. Null when dry. */
  waterRadius: number | null;
}

/**
 * Sea level when the terrain is below it, otherwise the inland water level
 * when that surface sits above the bed. Mouths at or below sea level stay
 * with the ocean, matching the water mesh.
 */
export function waterSurface(
  sample: PlanetSample,
  seaLevel: number,
): { height: number | null; depth: number } {
  let height: number | null = null;
  if (sample.seaRelativeHeight < -WATER_EPS) height = seaLevel;
  if (Number.isFinite(sample.waterLevel) && sample.waterLevel > sample.height + WATER_EPS) {
    if (height === null || sample.waterLevel > height) height = sample.waterLevel;
  }
  if (height === null) return { height: null, depth: 0 };
  const depth = height - sample.height;
  if (!(depth > WATER_EPS)) return { height: null, depth: 0 };
  return { height, depth };
}

/**
 * Full-detail ground at a direction. Walking calls this directly so a chunk
 * that has not uploaded yet cannot open a hole under the player.
 * Slope is the finite-difference normal from `surfaceFrame`, not a mesh average.
 */
export function queryGround(planet: Planet, direction: Vec3): GroundHit {
  const frame = surfaceFrame(planet.params, direction, planet.bake);
  const radius = planet.params.radius;
  const terrainRadius = Math.max(radius + frame.sample.height, radius * 1e-4);
  const water = waterSurface(frame.sample, effectiveSeaLevel(planet.params));
  return {
    direction: frame.direction,
    terrainHeight: frame.sample.height,
    terrainRadius,
    slope: frame.slope,
    normal: frame.normal,
    biomeId: frame.sample.biomeId,
    waterDepth: water.depth,
    waterHeight: water.height,
    waterRadius: water.height === null ? null : radius + water.height,
  };
}

/**
 * Height stored on a chunk vertex built at `gridStepMeters`.
 * Passing the chunk's own step reproduces the mesh, including feature fade.
 */
export function queryGroundHeight(planet: Planet, direction: Vec3, gridStepMeters: number): number {
  return sampleDirection(planet.params, direction, planet.bake, { gridStepMeters }).height;
}
