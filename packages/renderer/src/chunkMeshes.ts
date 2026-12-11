import type { ChunkRequest, Vec3 } from "@planet/engine";
import {
  BufferAttribute,
  BufferGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Sphere,
  Vector3,
} from "three";
import type { Frustum, Group, Object3D, PerspectiveCamera } from "three";
import { chunkCovers, chunkMeshKey, chunksToDisplay } from "./chunkCoverage";
import type { ChunkAttachment } from "./layers/types";
import { cameraFrustum, horizonOccluder, isBeyondHorizon } from "./culling";
import {
  floatingOriginOffset,
  wrapCamera,
  SALT_TEXTURE_PERIOD,
  TERRAIN_TEXTURE_PERIOD,
} from "./origin";
import { createTerrainMaterial } from "./terrainMaterial";

/**
 * Generation boundary. The explorer fulfills this from a worker pool.
 * A synchronous source is still accepted so tests can build a mesh inline.
 */
export interface ChunkMeshPayload {
  request: ChunkRequest;
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  /** Sea-relative height, meters. One value per vertex. Drives the terrain shader. */
  seaRelativeHeight?: Float32Array;
  /** Slope in radians. One value per vertex. */
  slope?: Float32Array;
  /** Planet-centered origin, meters. */
  origin: Vec3;
  boundingRadius: number;
  lit: boolean;
  /** Time spent inside the generator, milliseconds. */
  generateMs: number;
  /** Primary biome index. */
  biomeId?: Float32Array;
  biomeSecondary?: Float32Array;
  /** Weight of the primary biome. The remainder is the secondary. */
  biomeWeight?: Float32Array;
  materialId?: Float32Array;
  /** Channel coverage. The lit shader tints the thalweg. */
  riverMask?: Float32Array;
  /** Absolute inland water surface per vertex. NaN is dry. Skirts are ignored. */
  waterLevel?: Float32Array;
  /** Surface grid edge length, including the shared border. Water ignores skirts. */
  gridSize?: number;
  planetRadius?: number;
  seaLevel?: number;
  /**
   * 1 when this chunk is too coarse for instances and vegetation is on.
   * The terrain shader darkens forest and grassland so the canopy is still there.
   */
  scatterCanopy?: number;
  /** Instances placed for this chunk. Empty when the grid is too coarse. */
  scatterCount?: number;
  scatterPositions?: Float32Array;
  scatterYaw?: Float32Array;
  scatterScale?: Float32Array;
  scatterPhase?: Float32Array;
  scatterKind?: Uint8Array;
  scatterFamily?: Uint8Array;
  scatterVariant?: Uint8Array;
  scatterColor?: Uint8Array;
  scatterRank?: Uint8Array;
}

export interface ChunkMeshSource {
  buildChunk(request: ChunkRequest): ChunkMeshPayload | Promise<ChunkMeshPayload>;
}

export interface ChunkMeshFrame {
  selection: readonly ChunkRequest[];
  cameraWorld: Vec3;
  camera: PerspectiveCamera;
  /** Drop cached meshes when params or the debug channel change. */
  cacheKey: string;
  planetRadius: number;
  relief: number;
  /** Unit vector toward the sun. Drives the day-side sky fill. */
  sunDirection?: Vec3;
  /** 0 is airless. The sky fill fades with this. */
  atmosphereDensity?: number;
  /** Local rain darkening, 0–1. */
  wetness?: number;
  /** Local snow tint, 0–1. */
  snowCover?: number;
  /** Close-range normal and albedo strength. 0 disables the detail. */
  surfaceDetail?: number;
  /** Meters. Distant vegetated ground darkens out to this distance. */
  scatterRadius?: number;
  /** 0 skips the canopy tint. Vegetation density drives this. */
  canopyStrength?: number;
}

export interface ChunkMeshStats {
  chunkCount: number;
  visibleCount: number;
  maxLod: number;
  lastGenerateMs: number;
  averageGenerateMs: number;
}

export interface ChunkMeshManager {
  sync(frame: ChunkMeshFrame): ChunkMeshStats;
  dispose(): void;
}

interface Resident {
  key: string;
  request: ChunkRequest;
  mesh: Mesh;
  origin: Vec3;
  boundingRadius: number;
  extras: { attachment: ChunkAttachment; object: Object3D }[];
}

/**
 * GPU uploads per call. Generation runs off the main thread; this only bounds
 * how many new geometries are created before the browser gets to paint.
 * A parent-to-children swap is four meshes, and the six root faces fit too.
 */
const DEFAULT_BUILDS_PER_FRAME = 8;

/** New worker jobs per call. The selection is closest-first, and the pool reorders that batch by screen error. */
const REQUESTS_PER_FRAME = 64;

function isPromise(
  value: ChunkMeshPayload | Promise<ChunkMeshPayload>,
): value is Promise<ChunkMeshPayload> {
  return typeof (value as Promise<ChunkMeshPayload>).then === "function";
}

/**
 * Adds and removes chunk meshes to match the current selection.
 * Vertex buffers stay chunk-local. Each frame the mesh matrix is
 * `origin - camera`, computed in float64, so the GPU never sees a
 * planet-centered float32 position.
 */
export function createChunkMeshManager(
  parent: Group,
  source: ChunkMeshSource,
  options?: {
    buildsPerFrame?: number;
    attachments?: readonly ChunkAttachment[];
    biomePalette?: Uint8Array;
    materialPalette?: Uint8Array;
    biomeCount?: number;
    materialCount?: number;
    onResident?: {
      add(payload: ChunkMeshPayload): void;
      remove(key: string): void;
      clear(): void;
    };
  },
): ChunkMeshManager {
  const buildsPerFrame = options?.buildsPerFrame ?? DEFAULT_BUILDS_PER_FRAME;
  const attachments = options?.attachments ?? [];
  const onResident = options?.onResident;
  const resident = new Map<string, Resident>();
  const ready = new Map<string, ChunkMeshPayload>();
  const pending = new Set<string>();
  const placeSphere = new Sphere();
  const placeCenter = new Vector3();
  const litMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.86,
    metalness: 0,
  });
  const unlitMaterial = new MeshBasicMaterial({ vertexColors: true });
  const terrain = createTerrainMaterial(
    options?.biomePalette && options.materialPalette
      ? {
          biomeRgba: options.biomePalette,
          biomeCount: options.biomeCount ?? 1,
          materialRgba: options.materialPalette,
          materialCount: options.materialCount ?? 1,
        }
      : undefined,
  );
  let generation = 0;
  let cacheKey = "";
  let frame: ChunkMeshFrame | null = null;
  let lastGenerateMs = 0;
  let totalGenerateMs = 0;
  let generated = 0;

  function stats(selection: readonly ChunkRequest[], shown: ReadonlySet<string>): ChunkMeshStats {
    let visibleCount = 0;
    let maxLod = 0;
    for (const chunk of selection) maxLod = Math.max(maxLod, chunk.lod);
    for (const key of shown) {
      if (resident.get(key)?.mesh.visible) visibleCount += 1;
    }
    return {
      chunkCount: shown.size,
      visibleCount,
      maxLod,
      lastGenerateMs,
      averageGenerateMs: generated === 0 ? 0 : totalGenerateMs / generated,
    };
  }

  function disposeMesh(entry: Resident): void {
    for (const extra of entry.extras) {
      extra.object.removeFromParent();
      extra.attachment.dispose(extra.object);
    }
    entry.mesh.removeFromParent();
    entry.mesh.geometry.dispose();
    onResident?.remove(entry.key);
  }

  function clearResidents(): void {
    for (const entry of resident.values()) disposeMesh(entry);
    resident.clear();
    onResident?.clear();
    ready.clear();
    pending.clear();
    generated = 0;
    totalGenerateMs = 0;
    lastGenerateMs = 0;
  }

  function place(entry: Resident, frustum: Frustum): void {
    if (!frame) return;
    const render = floatingOriginOffset(entry.origin, frame.cameraWorld);
    entry.mesh.position.set(render.x, render.y, render.z);
    entry.mesh.updateMatrixWorld();
    placeCenter.set(render.x, render.y, render.z);
    placeSphere.center.copy(placeCenter);
    placeSphere.radius = entry.boundingRadius;
    const inFrustum = frustum.intersectsSphere(placeSphere);
    const overHorizon = isBeyondHorizon(
      frame.cameraWorld,
      entry.origin,
      entry.boundingRadius,
      horizonOccluder(frame.planetRadius, frame.relief),
    );
    entry.mesh.visible = inFrustum && !overHorizon;
  }

  function remember(payload: ChunkMeshPayload, key: string, builtGeneration: number): void {
    // A newer planet generation may already be using this key. Leave its
    // pending flag alone; the stale payload is discarded.
    if (builtGeneration !== generation || !frame) return;
    pending.delete(key);
    if (resident.has(key)) return;
    const stillWanted = frame.selection.some((request) => chunkMeshKey(request) === key);
    if (!stillWanted) return;
    ready.set(key, payload);
  }

  function upload(payload: ChunkMeshPayload): void {
    const key = chunkMeshKey(payload.request);
    ready.delete(key);
    if (resident.has(key)) return;
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(payload.positions, 3));
    geometry.setAttribute("normal", new BufferAttribute(payload.normals, 3));
    geometry.setAttribute("color", new BufferAttribute(payload.colors, 3));
    geometry.setIndex(new BufferAttribute(payload.indices, 1));
    const shaded =
      payload.lit && payload.slope !== undefined && payload.seaRelativeHeight !== undefined;
    if (payload.slope) geometry.setAttribute("slope", new BufferAttribute(payload.slope, 1));
    if (payload.seaRelativeHeight) {
      geometry.setAttribute("seaHeight", new BufferAttribute(payload.seaRelativeHeight, 1));
    }
    const vertexCount = payload.positions.length / 3;
    geometry.setAttribute(
      "biomeId",
      new BufferAttribute(payload.biomeId ?? new Float32Array(vertexCount), 1),
    );
    geometry.setAttribute(
      "biomeSecondary",
      new BufferAttribute(payload.biomeSecondary ?? new Float32Array(vertexCount), 1),
    );
    geometry.setAttribute(
      "biomeWeight",
      new BufferAttribute(payload.biomeWeight ?? new Float32Array(vertexCount).fill(1), 1),
    );
    geometry.setAttribute(
      "materialId",
      new BufferAttribute(payload.materialId ?? new Float32Array(vertexCount), 1),
    );
    geometry.setAttribute(
      "riverMask",
      new BufferAttribute(payload.riverMask ?? new Float32Array(vertexCount), 1),
    );
    geometry.setAttribute(
      "canopy",
      new BufferAttribute(new Float32Array(vertexCount).fill(payload.scatterCanopy ?? 0), 1),
    );
    const mesh = new Mesh(
      geometry,
      shaded ? terrain.material : payload.lit ? litMaterial : unlitMaterial,
    );
    mesh.name = `chunk:${key}`;
    mesh.frustumCulled = false;
    mesh.visible = false;
    const extras: Resident["extras"] = [];
    for (const attachment of attachments) {
      const object = attachment.create(payload);
      if (!object) continue;
      mesh.add(object);
      extras.push({ attachment, object });
    }
    parent.add(mesh);
    resident.set(key, {
      key,
      request: payload.request,
      mesh,
      origin: payload.origin,
      boundingRadius: payload.boundingRadius,
      extras,
    });
    onResident?.add(payload);
    lastGenerateMs = payload.generateMs;
    totalGenerateMs += payload.generateMs;
    generated += 1;
  }

  function residentRequests(): ChunkRequest[] {
    return [...resident.values()].map((entry) => entry.request);
  }

  function availableRequests(): ChunkRequest[] {
    return [...residentRequests(), ...[...ready.values()].map((payload) => payload.request)];
  }

  return {
    sync(next: ChunkMeshFrame): ChunkMeshStats {
      frame = next;
      terrain.uniforms.uRadius.value = next.planetRadius;
      terrain.uniforms.uAmplitude.value = next.relief;
      // Same camera that place() subtracts. The shader adds it back so the
      // grain stays on the planet instead of following the view.
      terrain.uniforms.uCameraWorld.value.set(
        next.cameraWorld.x,
        next.cameraWorld.y,
        next.cameraWorld.z,
      );
      const grain = wrapCamera(next.cameraWorld, TERRAIN_TEXTURE_PERIOD);
      const salt = wrapCamera(next.cameraWorld, SALT_TEXTURE_PERIOD);
      terrain.uniforms.uGrainCamera.value.set(grain.x, grain.y, grain.z);
      terrain.uniforms.uSaltCamera.value.set(salt.x, salt.y, salt.z);
      if (next.sunDirection) {
        terrain.uniforms.uSunDirection.value.set(
          next.sunDirection.x,
          next.sunDirection.y,
          next.sunDirection.z,
        );
      }
      if (next.atmosphereDensity !== undefined) {
        terrain.uniforms.uAtmosphereDensity.value = next.atmosphereDensity;
      }
      if (next.wetness !== undefined) terrain.uniforms.uWetness.value = next.wetness;
      if (next.snowCover !== undefined) terrain.uniforms.uSnowCover.value = next.snowCover;
      if (next.surfaceDetail !== undefined) {
        terrain.uniforms.uSurfaceDetail.value = next.surfaceDetail;
      }
      if (next.scatterRadius !== undefined) {
        terrain.uniforms.uScatterRadius.value = next.scatterRadius;
      }
      if (next.canopyStrength !== undefined) {
        terrain.uniforms.uCanopyStrength.value = next.canopyStrength;
      }
      if (next.cacheKey !== cacheKey) {
        generation += 1;
        cacheKey = next.cacheKey;
        clearResidents();
      }
      const builtGeneration = generation;
      let requested = 0;
      for (const request of next.selection) {
        if (requested >= REQUESTS_PER_FRAME) break;
        const key = chunkMeshKey(request);
        if (resident.has(key) || ready.has(key) || pending.has(key)) continue;
        requested += 1;
        pending.add(key);
        const result = source.buildChunk(request);
        if (isPromise(result)) {
          void result.then(
            (payload) => remember(payload, key, builtGeneration),
            () => {
              if (builtGeneration === generation) pending.delete(key);
            },
          );
        } else {
          remember(result, key, builtGeneration);
        }
      }

      // Upload only the chunks the coverage set wants. A parent stays the
      // coverage set until every replacement is ready, so a partial child
      // batch is staged (hidden) across frames and swapped in one call.
      const ideal = chunksToDisplay(next.selection, availableRequests());
      const pendingUploads = ideal.filter((request) => {
        const key = chunkMeshKey(request);
        return !resident.has(key) && ready.has(key);
      });
      for (const request of pendingUploads.slice(0, buildsPerFrame)) {
        const payload = ready.get(chunkMeshKey(request));
        if (payload) upload(payload);
      }

      const draw = chunksToDisplay(next.selection, residentRequests());
      const drawKeys = new Set(draw.map((request) => chunkMeshKey(request)));
      const wanted = new Set(next.selection.map((request) => chunkMeshKey(request)));
      const keep = new Set(drawKeys);
      for (const entry of resident.values()) {
        if (keep.has(entry.key) || !wanted.has(entry.key)) continue;
        const waitingOnParent = draw.some(
          (cover) => chunkCovers(cover, entry.request) && chunkMeshKey(cover) !== entry.key,
        );
        if (waitingOnParent) keep.add(entry.key);
      }

      const frustum = frame ? cameraFrustum(frame.camera) : null;
      for (const [key, entry] of resident) {
        if (!keep.has(key)) {
          disposeMesh(entry);
          resident.delete(key);
          continue;
        }
        if (!drawKeys.has(key) || !frustum) {
          entry.mesh.visible = false;
          continue;
        }
        place(entry, frustum);
      }
      return stats(next.selection, drawKeys);
    },
    dispose(): void {
      generation += 1;
      clearResidents();
      litMaterial.dispose();
      unlitMaterial.dispose();
      terrain.material.dispose();
      terrain.texture.dispose();
      terrain.detailTexture.dispose();
      terrain.biomeTexture.dispose();
      terrain.materialTexture.dispose();
      frame = null;
    },
  };
}
