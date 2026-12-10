/**
 * Rock colors. The classifier picks an id from plate and crust inputs;
 * these rows are only the debug and shader palette.
 */

export interface MaterialDef {
  id: string;
  index: number;
  label: string;
  color: readonly [number, number, number];
  /**
   * 0–1 glow. The material palette stores this in alpha so the terrain
   * shader can emit without a second attribute. Fresh lava is the only
   * material that is lit from inside.
   */
  emissive: number;
}

export const MATERIALS = [
  { id: "basalt", index: 0, label: "Basalt", color: [0.22, 0.24, 0.3], emissive: 0 },
  { id: "granite", index: 1, label: "Granite", color: [0.64, 0.56, 0.52], emissive: 0 },
  { id: "sedimentary", index: 2, label: "Sedimentary", color: [0.74, 0.64, 0.42], emissive: 0 },
  { id: "volcanic", index: 3, label: "Volcanic", color: [0.38, 0.16, 0.12], emissive: 0 },
  { id: "lava", index: 4, label: "Fresh lava", color: [0.95, 0.28, 0.05], emissive: 1 },
  {
    id: "stratified",
    index: 5,
    label: "Stratified",
    color: [0.76, 0.58, 0.36],
    emissive: 0,
  },
  { id: "sand", index: 6, label: "Sand", color: [0.84, 0.7, 0.42], emissive: 0 },
  { id: "salt", index: 7, label: "Salt", color: [0.95, 0.96, 0.93], emissive: 0 },
  { id: "ice", index: 8, label: "Ice", color: [0.78, 0.9, 0.96], emissive: 0 },
] as const satisfies readonly MaterialDef[];

export type MaterialId = (typeof MATERIALS)[number]["id"];

export const MATERIAL_COUNT = MATERIALS.length;

export const MATERIAL_BASALT = 0;
export const MATERIAL_GRANITE = 1;
export const MATERIAL_SEDIMENTARY = 2;
export const MATERIAL_VOLCANIC = 3;
export const MATERIAL_LAVA = 4;
/** Canyon walls. The terrain shader bands this row by elevation. */
export const MATERIAL_STRATIFIED = 5;
/** Dune fields. The terrain shader keeps this row sand-colored on a slip face. */
export const MATERIAL_SAND = 6;
/** Salt flats. The terrain shader draws a fine crack network on this row. */
export const MATERIAL_SALT = 7;
/** Glacier ice. The terrain shader keeps this row cold and smooth. */
export const MATERIAL_ICE = 8;

const MATERIAL_BY_INDEX = new Map<number, (typeof MATERIALS)[number]>(
  MATERIALS.map((material) => [material.index, material]),
);

export function materialByIndex(index: number): (typeof MATERIALS)[number] {
  const material = MATERIAL_BY_INDEX.get(index);
  if (!material) throw new Error(`Unknown material ${index}`);
  return material;
}

export function materialPaletteRgba(): Uint8Array {
  const data = new Uint8Array(MATERIAL_COUNT * 4);
  for (const material of MATERIALS) {
    const offset = material.index * 4;
    data[offset] = Math.round(material.color[0] * 255);
    data[offset + 1] = Math.round(material.color[1] * 255);
    data[offset + 2] = Math.round(material.color[2] * 255);
    data[offset + 3] = Math.round(Math.min(1, Math.max(0, material.emissive)) * 255);
  }
  return data;
}
