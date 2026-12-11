import {
  CHUNK_GRID_SIZE,
  chunkAcceptsScatter,
  colorChunk,
  createPlanet,
  effectiveSeaLevel,
  debugChannelMeta,
  scatterFromChunk,
} from "@planet/engine";
import type { ChunkRequest, DebugChannelId, PlanetParams } from "@planet/engine";
import type { ChunkMeshPayload } from "@planet/renderer";

/**
 * One chunk, colored for the debug channel.
 * Runs in a worker. The typed arrays own their buffers so the worker can
 * transfer them instead of structured-cloning a copy.
 */
export function buildChunkPayload(
  params: PlanetParams,
  channel: DebugChannelId,
  request: ChunkRequest,
): ChunkMeshPayload {
  const started = performance.now();
  const planet = createPlanet(params);
  const data = planet.buildChunk(request);
  const acceptsScatter = chunkAcceptsScatter(params, request);
  const scatter = acceptsScatter ? scatterFromChunk(data, params) : null;
  return {
    request,
    positions: data.positions,
    normals: data.normals,
    colors: colorChunk(params, data, channel),
    indices: data.indices,
    seaRelativeHeight: data.seaRelativeHeight,
    slope: data.slope,
    biomeId: data.biomeId,
    biomeSecondary: data.biomeSecondary,
    biomeWeight: data.biomeWeight,
    materialId: data.materialId,
    riverMask: data.riverMask,
    waterLevel: data.waterLevel,
    gridSize: CHUNK_GRID_SIZE,
    planetRadius: planet.params.radius,
    seaLevel: effectiveSeaLevel(planet.params),
    origin: data.origin,
    boundingRadius: data.boundingRadius,
    lit: debugChannelMeta(channel).lit,
    generateMs: performance.now() - started,
    scatterCanopy: !acceptsScatter && params.vegetationDensity > 0 ? 1 : 0,
    scatterCount: scatter?.count ?? 0,
    scatterPositions: scatter && scatter.count > 0 ? scatter.positions : undefined,
    scatterYaw: scatter && scatter.count > 0 ? scatter.yaw : undefined,
    scatterScale: scatter && scatter.count > 0 ? scatter.scale : undefined,
    scatterPhase: scatter && scatter.count > 0 ? scatter.phase : undefined,
    scatterKind: scatter && scatter.count > 0 ? scatter.kind : undefined,
    scatterFamily: scatter && scatter.count > 0 ? scatter.family : undefined,
    scatterVariant: scatter && scatter.count > 0 ? scatter.variant : undefined,
    scatterColor: scatter && scatter.count > 0 ? scatter.color : undefined,
    scatterRank: scatter && scatter.count > 0 ? scatter.rank : undefined,
  };
}

export function chunkPayloadBuffers(payload: ChunkMeshPayload): ArrayBuffer[] {
  const views: ArrayBufferView[] = [
    payload.positions,
    payload.normals,
    payload.colors,
    payload.indices,
  ];
  if (payload.seaRelativeHeight) views.push(payload.seaRelativeHeight);
  if (payload.slope) views.push(payload.slope);
  if (payload.biomeId) views.push(payload.biomeId);
  if (payload.biomeSecondary) views.push(payload.biomeSecondary);
  if (payload.biomeWeight) views.push(payload.biomeWeight);
  if (payload.materialId) views.push(payload.materialId);
  if (payload.riverMask) views.push(payload.riverMask);
  if (payload.waterLevel) views.push(payload.waterLevel);
  if (payload.scatterPositions) views.push(payload.scatterPositions);
  if (payload.scatterYaw) views.push(payload.scatterYaw);
  if (payload.scatterScale) views.push(payload.scatterScale);
  if (payload.scatterPhase) views.push(payload.scatterPhase);
  if (payload.scatterKind) views.push(payload.scatterKind);
  if (payload.scatterFamily) views.push(payload.scatterFamily);
  if (payload.scatterVariant) views.push(payload.scatterVariant);
  if (payload.scatterColor) views.push(payload.scatterColor);
  if (payload.scatterRank) views.push(payload.scatterRank);
  return views.map((view) => {
    if (!(view.buffer instanceof ArrayBuffer)) {
      throw new Error("Chunk buffers must be transferable ArrayBuffers");
    }
    return view.buffer;
  });
}
