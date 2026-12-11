import { SCATTER_KIND_GRASS, SCATTER_KIND_ROCK, SCATTER_KIND_SHRUB } from "@planet/engine";

export interface ScatterBand {
  in0: number;
  in1: number;
  out0: number;
  out1: number;
}

/**
 * Full, simplified, then billboard. Adjacent bands share their fade so a
 * walk replaces one mesh with the next instead of popping.
 * Distances are meters and already include the quality LOD scale.
 */
export function scatterLodBands(
  kind: number,
  drawRadius: number,
  lodScale: number,
): readonly [ScatterBand, ScatterBand, ScatterBand] {
  const scale = Math.max(0.25, lodScale);
  const radius = Math.max(8, drawRadius);
  const raw = rawBands(kind);
  const scaled = raw.map((band) => band.map((edge) => edge * scale));
  const full = finishBand(scaled[0] ?? [0, 0, 1, 2], radius);
  const simple = finishBand(scaled[1] ?? [0, 0, 1, 2], radius);
  const billboard = finishBand(scaled[2] ?? [0, 0, 1, 2], radius);
  // The card fades out inside the draw radius, so a chunk that has not
  // streamed in yet is still empty at the edge of the disk.
  billboard.out1 = Math.min(billboard.out1, radius * 0.96);
  billboard.out0 = Math.min(billboard.out0, billboard.out1);
  return [full, simple, billboard];
}

function rawBands(kind: number): readonly (readonly number[])[] {
  if (kind === SCATTER_KIND_SHRUB) {
    return [
      [0, 0, 36, 58],
      [36, 58, 120, 200],
      [120, 200, 320, 520],
    ];
  }
  if (kind === SCATTER_KIND_GRASS) {
    return [
      [0, 0, 18, 32],
      [18, 32, 70, 120],
      [70, 120, 180, 280],
    ];
  }
  if (kind === SCATTER_KIND_ROCK) {
    return [
      [0, 0, 48, 80],
      [48, 80, 180, 300],
      [180, 300, 700, 1_600],
    ];
  }
  return [
    [0, 0, 70, 115],
    [70, 115, 220, 360],
    [220, 360, 640, 980],
  ];
}

function finishBand(edges: readonly number[], radius: number): ScatterBand {
  const cap = Math.max(radius, 1);
  const in0 = Math.min(edges[0] ?? 0, cap);
  const in1 = Math.min(Math.max(edges[1] ?? in0, in0), cap);
  const out0 = Math.min(Math.max(edges[2] ?? in1, in1), cap);
  const out1 = Math.min(Math.max(edges[3] ?? out0, out0), cap);
  return { in0, in1, out0, out1 };
}
