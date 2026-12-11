import { describe, expect, it } from "vitest";
import { lightningPulse, vegetationDensity } from "./weather";

describe("weather rendering helpers", () => {
  it("keeps a frozen clock dark and pulses later", () => {
    expect(lightningPulse(0)).toBe(0);
    expect(lightningPulse(Number.NaN)).toBe(0);
    expect(lightningPulse(1.15)).toBeGreaterThan(0.5);
    expect(lightningPulse(4)).toBeLessThan(0.05);
  });

  it("withholds grass from biomes that do not grow it", () => {
    expect(vegetationDensity(0)).toBe(0);
    expect(vegetationDensity(1)).toBe(0);
    expect(vegetationDensity(7)).toBe(0);
    expect(vegetationDensity(11)).toBe(0);
    expect(vegetationDensity(4)).toBeGreaterThan(0.5);
    expect(vegetationDensity(8)).toBe(1);
  });
});
