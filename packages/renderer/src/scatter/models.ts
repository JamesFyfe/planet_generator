import { BufferAttribute, BufferGeometry, Color, Matrix3, Mesh, Vector3 } from "three";
import type { Material, Object3D, WebGLRenderer } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { SCATTER_MODEL_SPECS, type ScatterModelSpec } from "./catalog";
import { bakeImpostor, impostorFrame, type Impostor } from "./impostor";

export interface ScatterPrototype {
  family: number;
  variant: number;
  sway: number;
  shell: boolean;
  geometry: BufferGeometry;
  meshHeight: number;
  cardWidth: number;
  cardHeight: number;
  albedo: Impostor["texture"];
  target: Impostor["target"];
}

const WHITE = new Color(1, 1, 1);

/** Placed rocks stay low. The long axis is this many times the height. */
export const ROCK_MIN_WIDTH_OVER_HEIGHT = 2.7;
/** The short horizontal axis stays wider than the height, so a rock is not a fin. */
export const ROCK_MIN_DEPTH_OVER_HEIGHT = 1.75;

/**
 * Plants keep a uniform fit to `height`. Rocks in the pack are often pillars;
 * widen both horizontal axes until the mesh reads as a boulder or a slab.
 */
export function modelAxisScale(
  spec: Pick<ScatterModelSpec, "height" | "rock">,
  rawWidth: number,
  rawHeight: number,
  rawDepth: number,
): { sx: number; sy: number; sz: number } {
  if (!(rawWidth > 1e-4) || !(rawHeight > 1e-4) || !(rawDepth > 1e-4)) {
    throw new Error("Scatter model has no extent");
  }
  const sy = spec.height / rawHeight;
  if (!spec.rock) return { sx: sy, sy, sz: sy };
  let sx = sy;
  let sz = sy;
  const long = Math.max(rawWidth * sx, rawDepth * sz);
  const needLong = spec.height * ROCK_MIN_WIDTH_OVER_HEIGHT;
  if (long < needLong) {
    const boost = needLong / long;
    sx *= boost;
    sz *= boost;
  }
  const needShort = spec.height * ROCK_MIN_DEPTH_OVER_HEIGHT;
  if (rawWidth * sx < needShort) sx = needShort / rawWidth;
  if (rawDepth * sz < needShort) sz = needShort / rawDepth;
  return { sx, sy, sz };
}

function materialColor(material: Material | Material[], index: number, rock: boolean): Color {
  if (rock) return WHITE;
  const entry = Array.isArray(material) ? (material[index] ?? material[0]) : material;
  if (entry && "color" in entry && entry.color instanceof Color) return entry.color;
  return WHITE;
}

/**
 * One mesh in meters: base on y = 0, centered in x and z, vertex colors taken
 * from the glTF materials. Rocks stay white so the ground tint can color them.
 */
export function geometryFromModel(root: Object3D, spec: ScatterModelSpec): BufferGeometry {
  root.updateMatrixWorld(true);
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const point = new Vector3();
  const normal = new Vector3();
  const normalMatrix = new Matrix3();

  const push = (position: Vector3, direction: Vector3, color: Color) => {
    positions.push(position.x, position.y, position.z);
    normals.push(direction.x, direction.y, direction.z);
    colors.push(color.r, color.g, color.b);
  };

  root.traverse((obj) => {
    if (!(obj instanceof Mesh)) return;
    const source = obj.geometry;
    const positionAttr = source.getAttribute("position");
    const normalAttr = source.getAttribute("normal");
    if (!positionAttr) return;
    normalMatrix.getNormalMatrix(obj.matrixWorld);
    const index = source.getIndex();
    const count = index ? index.count : positionAttr.count;
    const groups =
      source.groups.length > 0 ? source.groups : [{ start: 0, count, materialIndex: 0 }];
    for (const group of groups) {
      const color = materialColor(obj.material, group.materialIndex ?? 0, spec.rock);
      const end = group.start + group.count;
      for (let cursor = group.start; cursor < end; cursor += 1) {
        const vertex = index ? index.getX(cursor) : cursor;
        point.fromBufferAttribute(positionAttr, vertex).applyMatrix4(obj.matrixWorld);
        if (normalAttr) {
          normal.fromBufferAttribute(normalAttr, vertex).applyMatrix3(normalMatrix).normalize();
        } else {
          normal.set(0, 1, 0);
        }
        push(point, normal, color);
      }
    }
    source.dispose();
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const material of materials) material.dispose();
  });

  if (positions.length < 9) throw new Error("Scatter model has no triangles");

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i] ?? 0;
    const y = positions[i + 1] ?? 0;
    const z = positions[i + 2] ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  const rawHeight = maxY - minY;
  const rawWidth = maxX - minX;
  const rawDepth = maxZ - minZ;
  const { sx, sy, sz } = modelAxisScale(spec, rawWidth, rawHeight, rawDepth);
  const midX = (minX + maxX) / 2;
  const midZ = (minZ + maxZ) / 2;
  const placed = new Float32Array(positions.length);
  const placedNormals = new Float32Array(normals.length);
  for (let i = 0; i < positions.length; i += 3) {
    placed[i] = ((positions[i] ?? 0) - midX) * sx;
    placed[i + 1] = ((positions[i + 1] ?? 0) - minY) * sy;
    placed[i + 2] = ((positions[i + 2] ?? 0) - midZ) * sz;
    const nx = (normals[i] ?? 0) / sx;
    const ny = (normals[i + 1] ?? 0) / sy;
    const nz = (normals[i + 2] ?? 0) / sz;
    const length = Math.hypot(nx, ny, nz) || 1;
    placedNormals[i] = nx / length;
    placedNormals[i + 1] = ny / length;
    placedNormals[i + 2] = nz / length;
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(placed, 3));
  geometry.setAttribute("normal", new BufferAttribute(placedNormals, 3));
  geometry.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
  return geometry;
}

export function modelWidth(geometry: BufferGeometry): number {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (!box) return 1;
  return Math.max(box.max.x - box.min.x, box.max.z - box.min.z, 0.05);
}

export async function loadScatterPrototypes(renderer: WebGLRenderer): Promise<ScatterPrototype[]> {
  const loader = new GLTFLoader();
  const loaded = await Promise.all(
    SCATTER_MODEL_SPECS.map(async (spec) => ({
      spec,
      gltf: await loader.loadAsync(spec.url),
    })),
  );
  const prototypes: ScatterPrototype[] = [];
  try {
    for (const { spec, gltf } of loaded) {
      const geometry = geometryFromModel(gltf.scene, spec);
      const frame = impostorFrame(modelWidth(geometry), spec.height);
      const baked = bakeImpostor(renderer, geometry, frame);
      prototypes.push({
        family: spec.family,
        variant: spec.variant,
        sway: spec.sway,
        shell: spec.shell,
        geometry,
        meshHeight: spec.height,
        cardWidth: baked.cardWidth,
        cardHeight: baked.cardHeight,
        albedo: baked.texture,
        target: baked.target,
      });
    }
  } catch (error) {
    for (const prototype of prototypes) disposePrototype(prototype);
    throw error;
  }
  return prototypes;
}

/** Drop a loader scene without keeping its GPU buffers. Used if baking is abandoned. */
export function disposePrototype(prototype: ScatterPrototype): void {
  prototype.geometry.dispose();
  prototype.target.dispose();
}
