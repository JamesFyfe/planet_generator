import type { FeatureLayer } from "./layer";
import { craterLayer } from "./craters";
import { volcanoLayer } from "./volcanoes";

/**
 * Geological stamps, applied in ascending `order` after the tectonic shelf
 * and the layered detail. Append a layer here. Do not edit the sampler.
 *
 * Orders in use: craters 100, volcanoes 200. Leave 300 for canyons.
 */
export const FEATURE_LAYERS: readonly FeatureLayer[] = [craterLayer, volcanoLayer].sort(
  (a, b) => a.order - b.order || a.id.localeCompare(b.id),
);
