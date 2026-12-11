import {
  SCATTER_FAMILY_COUNT,
  SCATTER_FAMILY_GRASS,
  SCATTER_FAMILY_ROCK,
  SCATTER_KIND_COUNT,
  SCATTER_VARIANT_COUNT,
  keepScatterInstance,
} from "@planet/engine";
import type { Vec3 } from "@planet/engine";
import {
  DoubleSide,
  DynamicDrawUsage,
  FrontSide,
  InstancedBufferAttribute,
  InstancedMesh,
  MeshStandardMaterial,
  type BufferGeometry,
  type Group,
  type IUniform,
  type WebGLRenderer,
} from "three";
import { chunkMeshKey } from "../chunkCoverage";
import type { ChunkMeshPayload } from "../chunkMeshes";
import { scatterLodBands, type ScatterBand } from "./bands";
import { cardGeometry } from "./cards";
import { disposePrototype, loadScatterPrototypes, type ScatterPrototype } from "./models";

export interface ScatterFrame {
  cameraWorld: Vec3;
  /** Meters. Instances past this are not submitted. */
  drawRadius: number;
  budgetScale: number;
  lodScale: number;
  grass: boolean;
  wind: number;
  /** Seconds. Drives the sway, not the planet clock. */
  time: number;
  show: boolean;
}

export interface ScatterStats {
  instances: number;
  draws: number;
}

interface Held {
  key: string;
  origin: Vec3;
  boundingRadius: number;
  count: number;
  positions: Float32Array;
  yaw: Float32Array;
  scale: Float32Array;
  phase: Float32Array;
  kind: Uint8Array;
  family: Uint8Array;
  variant: Uint8Array;
  color: Uint8Array;
  rank: Uint8Array;
}

interface Slot {
  mesh: InstancedMesh;
  capacity: number;
  count: number;
  family: number;
  variant: number;
  lod: number;
  kind: number;
  unit: boolean;
  width: number;
  height: number;
  phase: InstancedBufferAttribute;
  color: InstancedBufferAttribute;
  in0: IUniform<number>;
  in1: IUniform<number>;
  out0: IUniform<number>;
  out1: IUniform<number>;
}

const LOD_COUNT = 3;

const VERTEX_HOOK = /* glsl */ `
attribute float aPhase;
uniform float uTime;
uniform float uWind;
uniform float uSway;
uniform float uHeight;
uniform float uIn0;
uniform float uIn1;
uniform float uOut0;
uniform float uOut1;
varying float vFade;
`;

function capacityFor(family: number, lod: number): number {
  if (family === SCATTER_FAMILY_GRASS) return lod === 0 ? 700 : lod === 2 ? 7000 : 2800;
  if (family === SCATTER_FAMILY_ROCK) return lod === 0 ? 1_200 : lod === 2 ? 6_000 : 2_500;
  if (lod === 0) return 420;
  return lod === 2 ? 2800 : 1600;
}

function kindOfFamily(family: number): number {
  if (family <= 2) return 0;
  if (family <= 5) return 1;
  if (family === SCATTER_FAMILY_GRASS) return 2;
  return 3;
}

function normalize(x: number, y: number, z: number): { x: number; y: number; z: number } {
  const length = Math.hypot(x, y, z) || 1;
  return { x: x / length, y: y / length, z: z / length };
}

function cross(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/**
 * Instanced plants and rocks. Positions stay chunk-local until this writes
 * a camera-relative matrix, so the GPU never sees a planet-centered float32.
 * LOD bands overlap and scale to zero at their edges, which is what keeps a
 * walk from popping. Models load once; until they arrive the layer draws nothing.
 */
export function createScatterLayer(
  parent: Group,
  renderer: WebGLRenderer,
): {
  add(payload: ChunkMeshPayload): void;
  remove(key: string): void;
  clear(): void;
  update(frame: ScatterFrame): ScatterStats;
  dispose(): void;
} {
  const held = new Map<string, Held>();
  const time: IUniform<number> = { value: 0 };
  const wind: IUniform<number> = { value: 0.85 };
  const materials: MeshStandardMaterial[] = [];
  let slots: Slot[] = [];
  let slotByKey = new Map<string, Slot>();
  let disposed = false;
  let release: (() => void) | null = null;

  const mount = (prototypes: readonly ScatterPrototype[]): (() => void) => {
    const crossed = cardGeometry(true);
    const single = cardGeometry(false);
    const owned: BufferGeometry[] = [crossed, single];
    const targets = prototypes.map((prototype) => prototype.target);
    const byModel = new Map(
      prototypes.map((prototype) => [`${prototype.family}:${prototype.variant}`, prototype]),
    );
    const next: Slot[] = [];
    const keys = new Map<string, Slot>();
    for (let family = 0; family < SCATTER_FAMILY_COUNT; family += 1) {
      for (let variant = 0; variant < SCATTER_VARIANT_COUNT; variant += 1) {
        const prototype = byModel.get(`${family}:${variant}`);
        if (!prototype) continue;
        owned.push(prototype.geometry);
        for (let lod = 0; lod < LOD_COUNT; lod += 1) {
          const source = lod === 0 ? prototype.geometry : lod === 1 ? crossed : single;
          const slot = createSlot(source, prototype, lod, time, wind, materials);
          next.push(slot);
          keys.set(`${family}:${variant}:${lod}`, slot);
          parent.add(slot.mesh);
        }
      }
    }
    for (const geometry of owned) geometry.dispose();
    slots = next;
    slotByKey = keys;
    return () => {
      for (const slot of next) {
        slot.mesh.removeFromParent();
        slot.mesh.geometry.dispose();
      }
      for (const material of materials) material.dispose();
      for (const target of targets) target.dispose();
      materials.length = 0;
      slots = [];
      slotByKey = new Map();
    };
  };

  void loadScatterPrototypes(renderer).then(
    (prototypes) => {
      if (disposed) {
        for (const prototype of prototypes) disposePrototype(prototype);
        return;
      }
      release = mount(prototypes);
    },
    (error: unknown) => {
      console.error("Scatter models failed to load", error);
    },
  );

  function reset(): void {
    for (const slot of slots) slot.count = 0;
  }

  return {
    add(payload) {
      const count = payload.scatterCount ?? 0;
      if (
        count <= 0 ||
        !payload.scatterPositions ||
        !payload.scatterYaw ||
        !payload.scatterScale ||
        !payload.scatterPhase ||
        !payload.scatterKind ||
        !payload.scatterFamily ||
        !payload.scatterVariant ||
        !payload.scatterColor ||
        !payload.scatterRank
      ) {
        return;
      }
      const key = chunkMeshKey(payload.request);
      held.set(key, {
        key,
        origin: { ...payload.origin },
        boundingRadius: payload.boundingRadius,
        count,
        positions: payload.scatterPositions,
        yaw: payload.scatterYaw,
        scale: payload.scatterScale,
        phase: payload.scatterPhase,
        kind: payload.scatterKind,
        family: payload.scatterFamily,
        variant: payload.scatterVariant,
        color: payload.scatterColor,
        rank: payload.scatterRank,
      });
    },
    remove(key) {
      held.delete(key);
    },
    clear() {
      held.clear();
    },
    update(frame) {
      time.value = frame.time;
      wind.value = frame.wind;
      const bands: (readonly [ScatterBand, ScatterBand, ScatterBand])[] = [];
      for (let kind = 0; kind < SCATTER_KIND_COUNT; kind += 1) {
        bands.push(scatterLodBands(kind, frame.drawRadius, frame.lodScale));
      }
      for (const slot of slots) {
        const band = bands[slot.kind]?.[slot.lod];
        if (!band) continue;
        slot.in0.value = band.in0;
        slot.in1.value = band.in1;
        slot.out0.value = band.out0;
        slot.out1.value = band.out1;
      }
      reset();
      if (!frame.show || !(frame.drawRadius > 0) || slots.length === 0) {
        publish(slots, false);
        return { instances: 0, draws: 0 };
      }
      const camera = frame.cameraWorld;
      const ordered: { held: Held; distance: number }[] = [];
      for (const chunk of held.values()) {
        const dx = chunk.origin.x - camera.x;
        const dy = chunk.origin.y - camera.y;
        const dz = chunk.origin.z - camera.z;
        const distance = Math.hypot(dx, dy, dz);
        if (distance - chunk.boundingRadius > frame.drawRadius) continue;
        ordered.push({ held: chunk, distance });
      }
      ordered.sort((a, b) => a.distance - b.distance);
      for (const entry of ordered) writeChunk(entry.held, camera, frame, bands, slotByKey);
      return publish(slots, true);
    },
    dispose() {
      disposed = true;
      held.clear();
      release?.();
      release = null;
    },
  };
}

function createSlot(
  source: BufferGeometry,
  prototype: ScatterPrototype,
  lod: number,
  time: IUniform<number>,
  wind: IUniform<number>,
  materials: MeshStandardMaterial[],
): Slot {
  const unit = lod > 0;
  const capacity = capacityFor(prototype.family, lod);
  const geometry = source.clone();
  const phase = new InstancedBufferAttribute(new Float32Array(capacity), 1);
  phase.setUsage(DynamicDrawUsage);
  geometry.setAttribute("aPhase", phase);
  const color = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  color.setUsage(DynamicDrawUsage);
  const in0: IUniform<number> = { value: 0 };
  const in1: IUniform<number> = { value: 0 };
  const out0: IUniform<number> = { value: 1 };
  const out1: IUniform<number> = { value: 1 };
  const meshHeight = unit ? 1 : prototype.meshHeight;
  const material = new MeshStandardMaterial({
    color: 0xffffff,
    roughness: prototype.family === SCATTER_FAMILY_ROCK ? 0.94 : 0.8,
    metalness: 0,
    side: unit || prototype.shell ? DoubleSide : FrontSide,
    vertexColors: !unit,
    alphaTest: unit ? 0.35 : 0,
  });
  if (unit) material.map = prototype.albedo;
  material.customProgramCacheKey = () => "planet-scatter-sway-v3";
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time;
    shader.uniforms.uWind = wind;
    shader.uniforms.uSway = { value: prototype.sway };
    shader.uniforms.uHeight = { value: meshHeight };
    shader.uniforms.uIn0 = in0;
    shader.uniforms.uIn1 = in1;
    shader.uniforms.uOut0 = out0;
    shader.uniforms.uOut1 = out1;
    shader.vertexShader = `${VERTEX_HOOK}\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
float swayH = smoothstep(0.12, 0.92, position.y / max(uHeight, 0.001));
// uSway is a fraction of height. Meshes are already in meters, so scale by uHeight.
transformed.x += sin(uTime * 1.45 + aPhase * 6.2831853) * uWind * uSway * uHeight * swayH * swayH;
#ifdef USE_INSTANCING
  {
    float scatterDist = length(instanceMatrix[3].xyz);
    float fadeIn = uIn1 <= uIn0 + 0.001 ? 1.0 : smoothstep(uIn0, uIn1, scatterDist);
    float fadeOut = uOut1 <= uOut0 + 0.001 ? 1.0 : 1.0 - smoothstep(uOut0, uOut1, scatterDist);
    vFade = fadeIn * fadeOut;
  }
#else
  vFade = 1.0;
#endif`,
    );
    shader.vertexShader = shader.vertexShader.replace(
      "#include <project_vertex>",
      `vec4 mvPosition = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
  mvPosition.xyz = instanceMatrix[3].xyz + (mvPosition.xyz - instanceMatrix[3].xyz) * vFade;
#endif
mvPosition = modelViewMatrix * mvPosition;
gl_Position = projectionMatrix * mvPosition;`,
    );
    shader.fragmentShader = `varying float vFade;\n${shader.fragmentShader}`;
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <clipping_planes_fragment>",
      `#include <clipping_planes_fragment>
if (vFade < 0.03) discard;`,
    );
  };
  materials.push(material);
  const mesh = new InstancedMesh(geometry, material, capacity);
  mesh.instanceColor = color;
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.castShadow = false;
  mesh.receiveShadow = lod === 0;
  mesh.name = `scatter:${prototype.family}:${prototype.variant}:${lod}`;
  return {
    mesh,
    capacity,
    count: 0,
    family: prototype.family,
    variant: prototype.variant,
    lod,
    kind: kindOfFamily(prototype.family),
    unit,
    width: prototype.cardWidth,
    height: prototype.cardHeight,
    phase,
    color,
    in0,
    in1,
    out0,
    out1,
  };
}

function publish(slots: readonly Slot[], show: boolean): ScatterStats {
  let instances = 0;
  let draws = 0;
  for (const slot of slots) {
    slot.mesh.count = slot.count;
    slot.mesh.visible = show && slot.count > 0;
    slot.mesh.instanceMatrix.needsUpdate = true;
    slot.phase.needsUpdate = true;
    if (slot.mesh.instanceColor) slot.mesh.instanceColor.needsUpdate = true;
    instances += slot.count;
    if (slot.mesh.visible) draws += 1;
    slot.count = 0;
  }
  return { instances, draws };
}

function writeChunk(
  chunk: Held,
  camera: Vec3,
  frame: ScatterFrame,
  bands: readonly (readonly [ScatterBand, ScatterBand, ScatterBand])[],
  byKey: ReadonlyMap<string, Slot>,
): void {
  for (let index = 0; index < chunk.count; index += 1) {
    const kind = chunk.kind[index] ?? 0;
    const family = chunk.family[index] ?? 0;
    const rank = chunk.rank[index] ?? 255;
    if (!keepScatterInstance(rank, frame.budgetScale, kind, frame.grass)) continue;
    const lx = chunk.positions[index * 3] ?? 0;
    const ly = chunk.positions[index * 3 + 1] ?? 0;
    const lz = chunk.positions[index * 3 + 2] ?? 0;
    const px = chunk.origin.x - camera.x + lx;
    const py = chunk.origin.y - camera.y + ly;
    const pz = chunk.origin.z - camera.z + lz;
    const distance = Math.hypot(px, py, pz);
    if (distance > frame.drawRadius) continue;
    const up = normalize(chunk.origin.x + lx, chunk.origin.y + ly, chunk.origin.z + lz);
    const scatterScale = chunk.scale[index] ?? 1;
    const yaw = chunk.yaw[index] ?? 0;
    const kindBands = bands[kind];
    if (!kindBands) continue;
    const variant = chunk.variant[index] ?? 0;
    for (let lod = 0; lod < LOD_COUNT; lod += 1) {
      const band = kindBands[lod];
      if (!band || distance < band.in0 || distance > band.out1) continue;
      const slot = byKey.get(`${family}:${variant}:${lod}`);
      if (!slot || slot.count >= slot.capacity) continue;
      const basis = slot.unit && lod === 2 ? billboardBasis(up, px, py, pz) : yawBasis(up, yaw);
      const width = slot.unit ? slot.width * scatterScale : scatterScale;
      const height = slot.unit ? slot.height * scatterScale : scatterScale;
      const depth = slot.unit ? slot.width * scatterScale : scatterScale;
      writeMatrix(slot, slot.count, basis, width, height, depth, px, py, pz);
      const phaseArray = slot.phase.array as Float32Array;
      phaseArray[slot.count] = chunk.phase[index] ?? 0;
      const colorArray = slot.color.array as Float32Array;
      colorArray[slot.count * 3] = (chunk.color[index * 3] ?? 255) / 255;
      colorArray[slot.count * 3 + 1] = (chunk.color[index * 3 + 1] ?? 255) / 255;
      colorArray[slot.count * 3 + 2] = (chunk.color[index * 3 + 2] ?? 255) / 255;
      slot.count += 1;
    }
  }
}

function yawBasis(
  up: { x: number; y: number; z: number },
  yaw: number,
): {
  x: { x: number; y: number; z: number };
  y: { x: number; y: number; z: number };
  z: { x: number; y: number; z: number };
} {
  const hint = Math.abs(up.y) < 0.92 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const tangent = cross(hint, up);
  const x0 = normalize(tangent.x, tangent.y, tangent.z);
  const z0 = cross(x0, up);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const x = normalize(x0.x * c + z0.x * s, x0.y * c + z0.y * s, x0.z * c + z0.z * s);
  const z = normalize(-x0.x * s + z0.x * c, -x0.y * s + z0.y * c, -x0.z * s + z0.z * c);
  return { x, y: up, z };
}

function billboardBasis(
  up: { x: number; y: number; z: number },
  px: number,
  py: number,
  pz: number,
): {
  x: { x: number; y: number; z: number };
  y: { x: number; y: number; z: number };
  z: { x: number; y: number; z: number };
} {
  const toCamera = normalize(-px, -py, -pz);
  let right = cross(up, toCamera);
  if (Math.hypot(right.x, right.y, right.z) < 1e-4) {
    const hint = Math.abs(up.y) < 0.92 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    right = cross(hint, up);
  }
  const x = normalize(right.x, right.y, right.z);
  const z = cross(x, up);
  return { x, y: up, z };
}

function writeMatrix(
  slot: Slot,
  index: number,
  basis: {
    x: { x: number; y: number; z: number };
    y: { x: number; y: number; z: number };
    z: { x: number; y: number; z: number };
  },
  sx: number,
  sy: number,
  sz: number,
  px: number,
  py: number,
  pz: number,
): void {
  const array = slot.mesh.instanceMatrix.array as Float32Array;
  const offset = index * 16;
  array[offset] = basis.x.x * sx;
  array[offset + 1] = basis.x.y * sx;
  array[offset + 2] = basis.x.z * sx;
  array[offset + 3] = 0;
  array[offset + 4] = basis.y.x * sy;
  array[offset + 5] = basis.y.y * sy;
  array[offset + 6] = basis.y.z * sy;
  array[offset + 7] = 0;
  array[offset + 8] = basis.z.x * sz;
  array[offset + 9] = basis.z.y * sz;
  array[offset + 10] = basis.z.z * sz;
  array[offset + 11] = 0;
  array[offset + 12] = px;
  array[offset + 13] = py;
  array[offset + 14] = pz;
  array[offset + 15] = 1;
}
