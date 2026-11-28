import type { Vec3 } from "../noise/domainWarp";
import type { PlanetParams } from "../params";
import { getGlobalBake } from "../tectonics/bake";
import type { BakeSample } from "../tectonics/bake";
import { BoundaryKind } from "../tectonics/plates";
import {
  BOUNDARY_CONVERGENT,
  BOUNDARY_DIVERGENT,
  BOUNDARY_NONE,
  BOUNDARY_TRANSFORM,
  type PlateSample,
} from "./material";

/**
 * Plate class the climate bake stores.
 * Collision and subduction are convergent. Rifts and ridges are divergent.
 * Hotspot intensity is the volcanic channel; it does not move the height field.
 */
export function materialBoundary(kind: number): number {
  if (kind === BoundaryKind.collision || kind === BoundaryKind.subduction)
    return BOUNDARY_CONVERGENT;
  if (kind === BoundaryKind.rift || kind === BoundaryKind.ridge) return BOUNDARY_DIVERGENT;
  if (kind === BoundaryKind.transform) return BOUNDARY_TRANSFORM;
  return BOUNDARY_NONE;
}

export function plateFromBake(sample: BakeSample): PlateSample {
  return {
    crust: sample.crust >= 0.5 ? 1 : 0,
    boundary: materialBoundary(sample.boundary),
    volcanic: sample.hotspot,
  };
}

export function samplePlate(params: PlanetParams, direction: Vec3, _mask?: number): PlateSample {
  return plateFromBake(getGlobalBake(params).sample(direction));
}
