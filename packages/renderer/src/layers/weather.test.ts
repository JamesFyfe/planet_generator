import { describe, expect, it } from "vitest";
import { lightningPulse } from "./weather";

describe("weather rendering helpers", () => {
  it("keeps a frozen clock dark and pulses later", () => {
    expect(lightningPulse(0)).toBe(0);
    expect(lightningPulse(Number.NaN)).toBe(0);
    expect(lightningPulse(1.15)).toBeGreaterThan(0.5);
    expect(lightningPulse(4)).toBeLessThan(0.05);
  });
});
