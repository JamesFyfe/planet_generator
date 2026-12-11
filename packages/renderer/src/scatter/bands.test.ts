import { SCATTER_KIND_GRASS, SCATTER_KIND_TREE } from "@planet/engine";
import { describe, expect, it } from "vitest";
import { scatterLodBands } from "./bands";

describe("scatter LOD bands", () => {
  it("overlaps adjacent meshes so a walk does not pop", () => {
    for (const kind of [SCATTER_KIND_TREE, SCATTER_KIND_GRASS]) {
      const [full, simple, billboard] = scatterLodBands(kind, 560, 1);
      expect(simple.in0).toBeLessThanOrEqual(full.out0);
      expect(simple.in1).toBeGreaterThanOrEqual(full.out0);
      expect(full.out1).toBeGreaterThan(simple.in0);
      expect(billboard.in0).toBeLessThanOrEqual(simple.out0);
      expect(billboard.out1).toBeLessThanOrEqual(560);
      expect(billboard.out1).toBeGreaterThan(billboard.in0);
    }
  });

  it("keeps tree billboards out past the near ground and inside the canopy fade", () => {
    const [full, , billboard] = scatterLodBands(SCATTER_KIND_TREE, 1_600, 1);
    expect(billboard.out1).toBeGreaterThan(800);
    expect(billboard.out1).toBeLessThan(1_200);
    expect(full.out1).toBeLessThan(150);
    const grass = scatterLodBands(SCATTER_KIND_GRASS, 1_600, 1);
    expect(grass[2].out1).toBeGreaterThan(200);
    expect(grass[2].out1).toBeLessThan(400);
  });
});
