import {
  SCATTER_FAMILY_BROADLEAF,
  SCATTER_FAMILY_CONIFER,
  SCATTER_FAMILY_GRASS,
  SCATTER_FAMILY_ROCK,
  SCATTER_FAMILY_SAVANNA,
  SCATTER_FAMILY_SCRUB,
  SCATTER_FAMILY_SHRUB,
  SCATTER_FAMILY_TUNDRA,
} from "@planet/engine";

export interface ScatterModelSpec {
  family: number;
  variant: number;
  /** Height in meters. The source file is scaled to this. */
  height: number;
  sway: number;
  /** Grass and bushes are open shells. Closed trunks stay single-sided. */
  shell: boolean;
  /** Rocks are tinted by the ground, so the albedo stays white. */
  rock: boolean;
  url: string;
}

/**
 * Vite rewrites `new URL` only when the path is a string literal, so each
 * model is listed on its own line instead of built from a filename.
 */
export const SCATTER_MODEL_SPECS: readonly ScatterModelSpec[] = [
  {
    family: SCATTER_FAMILY_BROADLEAF,
    variant: 0,
    height: 8.6,
    sway: 0.14,
    shell: false,
    rock: false,
    url: new URL("../../assets/vegetation/CommonTree_1.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_BROADLEAF,
    variant: 1,
    height: 7.6,
    sway: 0.14,
    shell: false,
    rock: false,
    url: new URL("../../assets/vegetation/Willow_1.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_CONIFER,
    variant: 0,
    height: 12,
    sway: 0.1,
    shell: false,
    rock: false,
    url: new URL("../../assets/vegetation/PineTree_1.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_CONIFER,
    variant: 1,
    height: 10.4,
    sway: 0.1,
    shell: false,
    rock: false,
    url: new URL("../../assets/vegetation/PineTree_2.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_SAVANNA,
    variant: 0,
    height: 8.2,
    sway: 0.16,
    shell: false,
    rock: false,
    url: new URL("../../assets/vegetation/PalmTree_1.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_SAVANNA,
    variant: 1,
    height: 6.8,
    sway: 0.16,
    shell: false,
    rock: false,
    url: new URL("../../assets/vegetation/PalmTree_2.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_SCRUB,
    variant: 0,
    height: 3.6,
    sway: 0.05,
    shell: false,
    rock: false,
    url: new URL("../../assets/vegetation/Cactus_1.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_SCRUB,
    variant: 1,
    height: 2.8,
    sway: 0.05,
    shell: false,
    rock: false,
    url: new URL("../../assets/vegetation/Cactus_2.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_SHRUB,
    variant: 0,
    height: 1.45,
    sway: 0.28,
    shell: true,
    rock: false,
    url: new URL("../../assets/vegetation/Bush_1.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_SHRUB,
    variant: 1,
    height: 1.2,
    sway: 0.28,
    shell: true,
    rock: false,
    url: new URL("../../assets/vegetation/BushBerries_1.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_TUNDRA,
    variant: 0,
    height: 0.45,
    sway: 0.22,
    shell: true,
    rock: false,
    url: new URL("../../assets/vegetation/Plant_1.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_TUNDRA,
    variant: 1,
    height: 0.62,
    sway: 0.2,
    shell: true,
    rock: false,
    url: new URL("../../assets/vegetation/Plant_5.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_GRASS,
    variant: 0,
    height: 0.7,
    sway: 0.18,
    shell: true,
    rock: false,
    url: new URL("../../assets/vegetation/Grass.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_GRASS,
    variant: 1,
    height: 0.5,
    sway: 0.16,
    shell: true,
    rock: false,
    url: new URL("../../assets/vegetation/Grass_2.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_ROCK,
    variant: 0,
    height: 1.2,
    sway: 0,
    shell: false,
    rock: true,
    url: new URL("../../assets/vegetation/Rock_1.glb", import.meta.url).href,
  },
  {
    family: SCATTER_FAMILY_ROCK,
    variant: 1,
    height: 1.45,
    sway: 0,
    shell: false,
    rock: true,
    url: new URL("../../assets/vegetation/Rock_Moss_1.glb", import.meta.url).href,
  },
];
