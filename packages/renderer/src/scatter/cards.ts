import { BufferAttribute, BufferGeometry } from "three";

/** Unit quad, or two crossed quads. The instance matrix supplies meters. */
export function cardGeometry(crossed: boolean): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const quad = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    nx: number,
    ny: number,
    nz: number,
  ) => {
    const base = positions.length / 3;
    const corners: readonly (readonly [number, number, number, number, number])[] = [
      [0, 0, ax, ay, az],
      [1, 0, bx, by, bz],
      [1, 1, bx, by + 1, bz],
      [0, 1, ax, ay + 1, az],
    ];
    for (const [u, v, x, y, z] of corners) {
      positions.push(x, y, z);
      normals.push(nx, ny, nz);
      uvs.push(u, v);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  // Local +Z faces the camera once the billboard basis is applied.
  quad(-0.5, 0, 0, 0.5, 0, 0, 0, 0, 1);
  if (crossed) quad(0, 0, 0.5, 0, 0, -0.5, 1, 0, 0);
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setIndex(indices);
  return geometry;
}
