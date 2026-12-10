import type { ChunkData } from "./chunk";
import { chunkVertexDirection } from "./chunk";
import { colorForChannel } from "./debugChannels";
import type { DebugChannelId } from "./debugChannels";
import type { PlanetParams } from "./params";
import type { PlanetSample } from "./sample";
import type { GlobalBake } from "./tectonics/bake";
import { getGlobalBake } from "./tectonics/bake";

const TECTONIC_CHANNELS: ReadonlySet<DebugChannelId> = new Set([
  "plate",
  "boundary",
  "uplift",
  "crust",
  "hotspot",
]);

/** Vertex colors for an already-built chunk. Geometry stays cached when only the channel changes. */
export function colorChunk(
  params: PlanetParams,
  chunk: ChunkData,
  channel: DebugChannelId,
  bake?: GlobalBake,
): Float32Array {
  const count = chunk.height.length;
  const colors = new Float32Array(count * 3);
  const fields = TECTONIC_CHANNELS.has(channel) ? (bake ?? getGlobalBake(params)) : undefined;
  const blank = {
    plateId: 0,
    crust: 0,
    boundary: 0,
    boundaryDistance: 0,
    uplift: 0,
    hotspot: 0,
  };
  for (let index = 0; index < count; index++) {
    const tectonic = fields ? fields.sample(chunkVertexDirection(chunk.request, index)) : blank;
    const wind = index * 3;
    const sample: PlanetSample = {
      height: chunk.height[index] ?? 0,
      seaRelativeHeight: chunk.seaRelativeHeight[index] ?? 0,
      plateId: tectonic.plateId,
      crust: tectonic.crust,
      boundary: tectonic.boundary,
      boundaryDistance: tectonic.boundaryDistance,
      uplift: tectonic.uplift,
      hotspot: tectonic.hotspot,
      temperature: chunk.temperature[index] ?? 0,
      moisture: chunk.moisture[index] ?? 0,
      rainfall: chunk.rainfall[index] ?? 0,
      windX: chunk.wind[wind] ?? 0,
      windY: chunk.wind[wind + 1] ?? 0,
      windZ: chunk.wind[wind + 2] ?? 0,
      oceanDistance: 0,
      continentality: 0,
      biomeId: chunk.biomeId[index] ?? 0,
      secondaryBiomeId: chunk.biomeSecondary[index] ?? 0,
      biomeWeight: chunk.biomeWeight[index] ?? 1,
      materialId: chunk.materialId[index] ?? 0,
      featureMask: chunk.featureMask[index] ?? 0,
      carve: 0,
      riverMask: chunk.riverMask[index] ?? 0,
      riverWidth: chunk.riverWidth[index] ?? 0,
      flowX: chunk.flow[wind] ?? 0,
      flowY: chunk.flow[wind + 1] ?? 0,
      flowZ: chunk.flow[wind + 2] ?? 0,
      accumulation: chunk.accumulation[index] ?? 0,
      lakeMask: chunk.lakeMask[index] ?? 0,
      lakeLevel: chunk.lakeLevel[index] ?? 0,
      glacier: chunk.glacier[index] ?? 0,
      delta: chunk.delta[index] ?? 0,
      waterLevel: chunk.waterLevel[index] ?? Number.NaN,
    };
    const rgb = colorForChannel(
      channel,
      params,
      sample,
      chunk.slope[index] ?? 0,
      chunk.request.lod,
    );
    const offset = index * 3;
    colors[offset] = rgb[0];
    colors[offset + 1] = rgb[1];
    colors[offset + 2] = rgb[2];
  }
  return colors;
}
