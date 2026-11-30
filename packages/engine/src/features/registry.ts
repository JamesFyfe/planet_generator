import type { FeatureLayer } from "./layer";
import { canyonLayer } from "./canyons";
import { craterLayer } from "./craters";
import { duneLayer } from "./dunes";
import { islandLayer } from "./islands";
import { saltLayer } from "./salt";
import { volcanoLayer } from "./volcanoes";

/**
 * Geological stamps, applied in ascending `order` after the tectonic shelf
 * and the layered detail. Append a layer here. Do not edit the sampler.
 *
 * Orders in use: craters 100, volcanoes 200, canyons 300, islands 400,
 * dunes 500, salt 600.
 */
export const FEATURE_LAYERS: readonly FeatureLayer[] = [
  craterLayer,
  volcanoLayer,
  canyonLayer,
  islandLayer,
  duneLayer,
  saltLayer,
].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
