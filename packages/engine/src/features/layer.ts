import type { Vec3 } from "../noise/domainWarp";
import type { PlanetParams } from "../params";

/**
 * One seeded stamp on the sphere.
 * A layer may put extra fields on the object. Only the layer that generated
 * the stamp reads those fields. `id` is unique inside that layer.
 */
export interface FeatureStamp {
  readonly id: number;
  /** Unit direction of the stamp center. */
  readonly direction: Vec3;
  /** Angular radius of the influence disk, radians. Outside this the stamp is a no-op. */
  readonly influence: number;
  /** 0 is the youngest stamp, 1 is the oldest. */
  readonly age: number;
}

/**
 * Spatial index for one layer's stamps.
 * `query` returns every stamp whose influence disk overlaps the spherical cap,
 * and omits stamps with `influence` below `minInfluence`.
 */
export interface FeatureIndex {
  readonly stamps: readonly FeatureStamp[];
  query(direction: Vec3, angularRadius: number, minInfluence?: number): readonly FeatureStamp[];
}

export interface FeatureHeightContext {
  readonly params: PlanetParams;
  /** Height before any feature layer, in meters. Cuts should not erase this shelf. */
  readonly baseHeight: number;
  /**
   * Chunk grid step in meters. Omit for a full-detail sample.
   * Layers fade stamps smaller than a few steps so a coarse mesh does not alias them.
   */
  readonly gridStepMeters?: number;
}

export interface FeatureSurface {
  biomeId: number;
  secondaryBiomeId: number;
  biomeWeight: number;
  materialId: number;
}

export interface FeatureSurfaceContext extends FeatureHeightContext, FeatureSurface {}

/** Fields left undefined stay as the surface the pipeline has so far. */
export interface FeatureOverride {
  biomeId?: number;
  secondaryBiomeId?: number;
  biomeWeight?: number;
  materialId?: number;
}

/**
 * One geological process. The height pipeline runs every registered layer
 * in ascending `order` after the tectonic shelf and the layered detail.
 * Adding a layer is a new file plus a row in `FEATURE_LAYERS`. Sampling and
 * chunk generation walk that list; they do not name individual layers.
 */
export interface FeatureLayer {
  readonly id: string;
  /** Lower order runs first. Use a unique value; bands of 100 leave gaps. */
  readonly order: number;
  generate(params: PlanetParams): FeatureIndex;
  /**
   * Smallest influence worth retrieving for this grid step.
   * Coarse chunks use it to skip stamps the fade will zero out.
   */
  minQueryInfluence?(context: FeatureHeightContext): number;
  /** False drops a stamp from a chunk's candidate list. */
  cull?(stamp: FeatureStamp, context: FeatureHeightContext): boolean;
  applyHeight(
    direction: Vec3,
    height: number,
    context: FeatureHeightContext,
    nearby: readonly FeatureStamp[],
  ): number;
  applySurface?(
    direction: Vec3,
    context: FeatureSurfaceContext,
    nearby: readonly FeatureStamp[],
  ): FeatureOverride | undefined;
  /** Coverage in [0, 1] for the feature debug mask. */
  mask?(direction: Vec3, nearby: readonly FeatureStamp[], context: FeatureHeightContext): number;
}
