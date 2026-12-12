import { SCATTER_FAMILY_COUNT, SCATTER_FAMILY_ROCK, SCATTER_VARIANT_COUNT } from "@planet/engine";
import { BoxGeometry, Mesh, MeshStandardMaterial } from "three";
import { describe, expect, it } from "vitest";
import { SCATTER_MODEL_SPECS } from "./catalog";
import { impostorFrame, potSize } from "./impostor";
import { geometryFromModel, modelAxisScale } from "./models";

describe("scatter model catalog", () => {
  it("covers every family and variant", () => {
    expect(SCATTER_MODEL_SPECS).toHaveLength(SCATTER_FAMILY_COUNT * SCATTER_VARIANT_COUNT);
    for (let family = 0; family < SCATTER_FAMILY_COUNT; family += 1) {
      for (let variant = 0; variant < SCATTER_VARIANT_COUNT; variant += 1) {
        const match = SCATTER_MODEL_SPECS.filter(
          (spec) => spec.family === family && spec.variant === variant,
        );
        expect(match).toHaveLength(1);
        expect(match[0]?.height).toBeGreaterThan(0);
        expect(match[0]?.url.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("rock scale", () => {
  it("turns a tall narrow mesh into a boulder", () => {
    const source = new BoxGeometry(0.4, 2.4, 0.42);
    const material = new MeshStandardMaterial();
    const mesh = new Mesh(source, material);
    const placed = geometryFromModel(mesh, {
      family: SCATTER_FAMILY_ROCK,
      variant: 0,
      height: 0.8,
      sway: 0,
      shell: false,
      rock: true,
      url: "memory://pillar",
    });
    placed.computeBoundingBox();
    const box = placed.boundingBox;
    expect(box).toBeTruthy();
    const width = Math.max(
      (box?.max.x ?? 0) - (box?.min.x ?? 0),
      (box?.max.z ?? 0) - (box?.min.z ?? 0),
    );
    const depth = Math.min(
      (box?.max.x ?? 0) - (box?.min.x ?? 0),
      (box?.max.z ?? 0) - (box?.min.z ?? 0),
    );
    const height = (box?.max.y ?? 0) - (box?.min.y ?? 0);
    expect(width).toBeGreaterThan(height);
    expect(depth).toBeGreaterThan(height);
    placed.dispose();
    source.dispose();
    material.dispose();
  });

  it("keeps the pack rocks wider than they are tall", () => {
    const measured = [
      { width: 0.912, height: 0.708, depth: 1.142, target: 0.82 },
      { width: 0.912, height: 0.708, depth: 1.142, target: 1.05 },
      { width: 0.744, height: 0.784, depth: 1.251, target: 0.58 },
      { width: 0.738, height: 0.557, depth: 0.803, target: 0.7 },
    ];
    for (const rock of measured) {
      const scale = modelAxisScale(
        { height: rock.target, rock: true },
        rock.width,
        rock.height,
        rock.depth,
      );
      const placedWidth = Math.max(rock.width * scale.sx, rock.depth * scale.sz);
      const placedDepth = Math.min(rock.width * scale.sx, rock.depth * scale.sz);
      const placedHeight = rock.height * scale.sy;
      expect(placedWidth).toBeGreaterThan(placedHeight);
      expect(placedDepth).toBeGreaterThan(placedHeight);
    }
    const rocks = SCATTER_MODEL_SPECS.filter((spec) => spec.rock);
    expect(rocks.length).toBe(SCATTER_VARIANT_COUNT);
    for (const spec of rocks) expect(spec.height).toBeGreaterThan(0);
  });
});

describe("impostor frame", () => {
  it("uses a power-of-two texture with the card's aspect", () => {
    const frame = impostorFrame(4, 10);
    expect(potSize(frame.texW)).toBe(frame.texW);
    expect(potSize(frame.texH)).toBe(frame.texH);
    expect(frame.texW / frame.texH).toBeCloseTo(frame.cardWidth / frame.cardHeight, 5);
    expect(frame.cardWidth).toBeGreaterThanOrEqual(4 * 1.08 - 1e-6);
    expect(frame.cardHeight).toBeGreaterThanOrEqual(10 * 1.06 - 1e-6);
  });
});
