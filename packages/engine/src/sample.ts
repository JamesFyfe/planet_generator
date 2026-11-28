import { sampleClimate } from "./climate/bake";
import type { Vec3 } from "./noise/domainWarp";
import type { PlanetParams } from "./params";
import { terrainHeight } from "./terrain";
import type { GlobalBake } from "./tectonics/bake";
import { getGlobalBake } from "./tectonics/bake";
import { add, clamp, cross, dot, normalize, scale, sub } from "./vec3";

export interface PlanetSample {
  /** Radial displacement from the planet radius, in meters. Tectonic shelf plus layered detail. */
  height: number;
  /** `height - seaLevel`, in meters. Negative is below sea level. */
  seaRelativeHeight: number;
  /** Owning plate. The cells partition the sphere. */
  plateId: number;
  /** `CrustKind.oceanic` or `CrustKind.continental`. */
  crust: number;
  /** `BoundaryKind` of the nearest boundary. */
  boundary: number;
  /** Radians to that boundary. */
  boundaryDistance: number;
  /** Boundary relief in meters, before the crust shelf and detail noise. */
  uplift: number;
  /** Hotspot kernel in [0, 1]. */
  hotspot: number;
  /** Mean annual surface temperature, °C. */
  temperature: number;
  /** 0 dry, 1 saturated. */
  moisture: number;
  /** Moisture dropped on the coarse cell, in the same 0–1 units. */
  rainfall: number;
  windX: number;
  windY: number;
  windZ: number;
  /** Meters to the nearest ocean cell on the climate bake. */
  oceanDistance: number;
  /** 0 on the coast, approaching 1 deep inland. */
  continentality: number;
  biomeId: number;
  secondaryBiomeId: number;
  /** Weight of {@link biomeId}. The remainder is the secondary biome. */
  biomeWeight: number;
  materialId: number;
}

export interface SurfaceFrame {
  direction: Vec3;
  /** Planet-centered position divided by radius, so the undisturbed body is the unit sphere. */
  position: Vec3;
  normal: Vec3;
  /** Angle between the normal and the radial direction, in radians. */
  slope: number;
  sample: PlanetSample;
}

/**
 * Sampler surface used by the single-resolution mesh.
 * `createPlanet` lives in `planet.ts` so chunk generation can call
 * `sampleDirection` without a cycle through the chunk builder.
 */
export interface Planet {
  readonly params: PlanetParams;
  sample(dir: Vec3): PlanetSample;
}

/**
 * Finite-difference step in radians on the unit sphere.
 * Small enough to follow the displacement, large enough that float64
 * subtraction still sees the slope.
 */
const NORMAL_EPSILON = 1e-4;

const Y_AXIS: Vec3 = { x: 0, y: 1, z: 0 };
const X_AXIS: Vec3 = { x: 1, y: 0, z: 0 };

function fieldsFor(params: PlanetParams, bake?: GlobalBake): GlobalBake {
  return bake ?? getGlobalBake(params);
}

/**
 * Tectonic shelf plus layered detail, in meters.
 * The shelf is the continent and the boundary belts. Layered noise stays
 * inside `amplitude` and is zero when relief is zero, so the bake is what
 * remains. Direction-only sampling keeps cube edges and poles seamless.
 */
function heightAt(params: PlanetParams, unitDir: Vec3, bake?: GlobalBake): number {
  const tectonic = fieldsFor(params, bake).sample(unitDir);
  return tectonic.height + terrainHeight(params, unitDir);
}

function assertRadius(radius: number): void {
  if (!Number.isFinite(radius) || radius <= 0) {
    throw new Error("radius must be a finite number > 0");
  }
}

export function sampleDirection(params: PlanetParams, dir: Vec3, bake?: GlobalBake): PlanetSample {
  const direction = normalize(dir);
  const fields = fieldsFor(params, bake);
  const tectonic = fields.sample(direction);
  const height = tectonic.height + terrainHeight(params, direction);
  const seaRelativeHeight = height - params.seaLevel;
  return {
    height,
    seaRelativeHeight,
    plateId: tectonic.plateId,
    crust: tectonic.crust,
    boundary: tectonic.boundary,
    boundaryDistance: tectonic.boundaryDistance,
    uplift: tectonic.uplift,
    hotspot: tectonic.hotspot,
    ...sampleClimate(params, direction, seaRelativeHeight),
  };
}

function displaced(params: PlanetParams, dir: Vec3, bake?: GlobalBake): Vec3 {
  const direction = normalize(dir);
  const height = heightAt(params, direction, bake);
  return scale(direction, 1 + height / params.radius);
}

function tangentFrame(direction: Vec3): { tangent: Vec3; bitangent: Vec3 } {
  // A radial vector parallel to the reference axis would make the cross product vanish.
  const reference = Math.abs(direction.y) < 0.9 ? Y_AXIS : X_AXIS;
  const tangent = normalize(cross(reference, direction));
  const bitangent = normalize(cross(direction, tangent));
  return { tangent, bitangent };
}

/**
 * Normal from central differences on the displaced sphere, not from the mesh.
 * Edge vertices on adjacent cube faces share a direction, so they share this normal.
 */
export function surfaceFrame(params: PlanetParams, dir: Vec3, bake?: GlobalBake): SurfaceFrame {
  assertRadius(params.radius);
  const direction = normalize(dir);
  const fields = fieldsFor(params, bake);
  const sampled = sampleDirection(params, direction, fields);
  const position = scale(direction, 1 + sampled.height / params.radius);
  const { tangent, bitangent } = tangentFrame(direction);
  const aheadT = displaced(params, add(direction, scale(tangent, NORMAL_EPSILON)), fields);
  const aheadB = displaced(params, add(direction, scale(bitangent, NORMAL_EPSILON)), fields);
  const normal = normalize(cross(sub(aheadT, position), sub(aheadB, position)));
  const slope = Math.acos(clamp(dot(normal, direction), -1, 1));
  const sample = {
    ...sampled,
    ...sampleClimate(params, direction, sampled.seaRelativeHeight, slope),
  };
  return { direction, position, normal, slope, sample };
}
