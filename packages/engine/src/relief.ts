/**
 * Shelf, basin, and the relief slider are meters on a planet of this radius.
 * A smaller world uses the same shape, so a 5 km planet is not a 4 km
 * mountain range wrapped around a marble. The tectonic cubemap stays in
 * these reference meters; callers scale when they build a surface.
 */
export const RELIEF_REFERENCE_RADIUS_M = 50_000;

/** 1 at {@link RELIEF_REFERENCE_RADIUS_M}. Linear in radius. */
export function reliefScale(radius: number): number {
  if (!Number.isFinite(radius) || radius <= 0) return 1;
  return radius / RELIEF_REFERENCE_RADIUS_M;
}

/** Sea level in the same meters as the scaled height field. */
export function effectiveSeaLevel(params: { radius: number; seaLevel: number }): number {
  return params.seaLevel * reliefScale(params.radius);
}
