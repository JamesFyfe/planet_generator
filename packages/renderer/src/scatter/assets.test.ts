import { SCATTER_FAMILY_COUNT, SCATTER_VARIANT_COUNT } from "@planet/engine";
import { describe, expect, it } from "vitest";
import { SCATTER_MODEL_SPECS } from "./catalog";
import { impostorFrame, potSize } from "./impostor";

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
