import type { Vec3 } from "../noise/domainWarp";
import { PLANET_PARAM_REGISTRY, type PlanetParams } from "../params";
import type {
  FeatureHeightContext,
  FeatureIndex,
  FeatureLayer,
  FeatureOverride,
  FeatureStamp,
  FeatureSurface,
  FeatureSurfaceContext,
} from "./layer";
import { FEATURE_LAYERS } from "./registry";

interface LayerEntry {
  readonly layer: FeatureLayer;
  readonly index: FeatureIndex;
}

interface PlanetFeatures {
  readonly empty: boolean;
  readonly layers: readonly LayerEntry[];
}

const CACHE_LIMIT = 4;
const cache = new Map<string, PlanetFeatures>();

function featureKey(params: PlanetParams): string {
  const parts = [String(params.version)];
  for (const meta of PLANET_PARAM_REGISTRY) parts.push(String(params[meta.key]));
  return parts.join("|");
}

function planetFeatures(params: PlanetParams): PlanetFeatures {
  const key = featureKey(params);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const layers = FEATURE_LAYERS.map((layer) => ({ layer, index: layer.generate(params) }));
  const empty = layers.every((entry) => entry.index.stamps.length === 0);
  const built: PlanetFeatures = { empty, layers };
  cache.set(key, built);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return built;
}

/** Stamps near one chunk, already culled for that chunk's grid step. */
export type PreparedFeatures = ReadonlyMap<string, readonly FeatureStamp[]>;

export interface SampleDetail {
  gridStepMeters?: number;
  prepared?: PreparedFeatures;
}

function contextFor(
  params: PlanetParams,
  baseHeight: number,
  detail?: SampleDetail,
): FeatureHeightContext {
  return { params, baseHeight, gridStepMeters: detail?.gridStepMeters };
}

function nearbyFor(
  entry: LayerEntry,
  direction: Vec3,
  context: FeatureHeightContext,
  prepared: PreparedFeatures | undefined,
): readonly FeatureStamp[] {
  if (prepared) return prepared.get(entry.layer.id) ?? [];
  const minInfluence = entry.layer.minQueryInfluence?.(context) ?? 0;
  return entry.index.query(direction, 0, minInfluence);
}

/**
 * Feature displacement for one direction.
 * An empty registry, or density zero, returns `baseHeight` unchanged.
 */
export function applyFeatureHeight(
  params: PlanetParams,
  direction: Vec3,
  baseHeight: number,
  detail?: SampleDetail,
): { height: number; featureMask: number } {
  const planet = planetFeatures(params);
  if (planet.empty) return { height: baseHeight, featureMask: 0 };
  const context = contextFor(params, baseHeight, detail);
  let height = baseHeight;
  let featureMask = 0;
  for (const entry of planet.layers) {
    const nearby = nearbyFor(entry, direction, context, detail?.prepared);
    height = entry.layer.applyHeight(direction, height, context, nearby);
    if (entry.layer.mask) {
      featureMask = Math.max(featureMask, entry.layer.mask(direction, nearby, context));
    }
  }
  return { height, featureMask };
}

/** Later layers see the surface earlier layers already overrode. */
export function applyFeatureSurface(
  params: PlanetParams,
  direction: Vec3,
  surface: FeatureSurface,
  detail?: SampleDetail,
): FeatureSurface {
  const planet = planetFeatures(params);
  if (planet.empty) return surface;
  const context = contextFor(params, 0, detail);
  let current = surface;
  for (const entry of planet.layers) {
    if (!entry.layer.applySurface) continue;
    const nearby = nearbyFor(entry, direction, context, detail?.prepared);
    const featureContext: FeatureSurfaceContext = { ...context, ...current };
    const override: FeatureOverride | undefined = entry.layer.applySurface(
      direction,
      featureContext,
      nearby,
    );
    if (!override) continue;
    current = {
      biomeId: override.biomeId ?? current.biomeId,
      secondaryBiomeId: override.secondaryBiomeId ?? current.secondaryBiomeId,
      biomeWeight: override.biomeWeight ?? current.biomeWeight,
      materialId: override.materialId ?? current.materialId,
    };
  }
  return current;
}

/**
 * Stamps a chunk can touch. Built once per chunk so each vertex filters a
 * short list instead of querying the sphere again.
 */
export function prepareChunkFeatures(
  params: PlanetParams,
  center: Vec3,
  angularRadius: number,
  gridStepMeters: number,
): PreparedFeatures {
  const planet = planetFeatures(params);
  const prepared = new Map<string, readonly FeatureStamp[]>();
  if (planet.empty) return prepared;
  const context = contextFor(params, 0, { gridStepMeters });
  for (const entry of planet.layers) {
    const minInfluence = entry.layer.minQueryInfluence?.(context) ?? 0;
    let nearby = entry.index.query(center, angularRadius, minInfluence);
    if (entry.layer.cull) {
      nearby = nearby.filter((stamp) => entry.layer.cull?.(stamp, context) !== false);
    }
    prepared.set(entry.layer.id, nearby);
  }
  return prepared;
}

export function featureLayerIndex(params: PlanetParams, id: string): FeatureIndex | undefined {
  return planetFeatures(params).layers.find((entry) => entry.layer.id === id)?.index;
}
