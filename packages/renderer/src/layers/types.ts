import type { PlanetParams, Vec3 } from "@planet/engine";
import type { Object3D, PerspectiveCamera } from "three";
import type { ChunkMeshPayload } from "../chunkMeshes";

/**
 * One frame of renderer state. `timeSeconds` is supplied by the app.
 * The engine never sees it.
 */
/** Local weather at the camera. Null on an airless body. */
export interface WeatherView {
  rain: number;
  snow: number;
  fog: number;
  haze: number;
  dust: number;
  storm: number;
  lightning: number;
  aurora: number;
  windSpeed: number;
  windX: number;
  windY: number;
  windZ: number;
  poleX: number;
  poleY: number;
  poleZ: number;
  /** Meters above the blocking surface. */
  altitude: number;
  upX: number;
  upY: number;
  upZ: number;
  biomeId: number;
}

/** Equirectangular mean cloud cover. R cover, G moisture, B rainfall, A belt. */
export interface CloudFieldView {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface PlanetRenderState {
  params: PlanetParams;
  timeSeconds: number;
  cameraWorld: Vec3;
  camera: PerspectiveCamera;
  /** Unit vector from the planet center toward the sun. */
  sunDirection: Vec3;
  /** Planet spin in radians, same angle the sun and the stars share. */
  spinAngle: number;
  weather: WeatherView | null;
  cloudField: CloudFieldView | null;
}

/**
 * A full-screen or shell effect: stars, lighting, atmosphere, clouds.
 * Register a new one in `createPlanetVisuals`.
 */
export interface PlanetLayer {
  readonly name: string;
  update(state: PlanetRenderState): void;
  dispose(): void;
}

/**
 * Geometry that must share a terrain chunk's floating origin.
 * The mesh manager parents the object to the chunk mesh, whose
 * translation is `origin - camera` computed in float64.
 */
export interface ChunkAttachment {
  readonly name: string;
  create(payload: ChunkMeshPayload): Object3D | null;
  dispose(object: Object3D): void;
}
