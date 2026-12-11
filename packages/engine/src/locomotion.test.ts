import { describe, expect, it } from "vitest";
import type { GroundHit } from "./ground";
import {
  EYE_HEIGHT,
  GRAVITY,
  JUMP_SPEED,
  SWIM_EYE,
  WADE_DEPTH,
  WALK_SPEED,
  alignLook,
  flySpeed,
  landBody,
  stepBody,
  stepFly,
} from "./locomotion";
import type { BodyInput, BodyState, FlyInput } from "./locomotion";
import type { Vec3 } from "./noise/domainWarp";
import { add, dot, length, normalize, scale, sub } from "./vec3";

const idle: BodyInput = {
  forward: 0,
  strafe: 0,
  jump: false,
  sprint: false,
  lookYaw: 0,
  lookPitch: 0,
  dt: 1 / 30,
};

function flat(terrainRadius: number, waterRadius: number | null = null) {
  return (dir: Vec3): GroundHit => {
    const direction = normalize(dir);
    const depth = waterRadius === null ? 0 : Math.max(0, waterRadius - terrainRadius);
    const wet = depth > 0 && waterRadius !== null;
    return {
      direction,
      terrainHeight: 0,
      terrainRadius,
      slope: 0,
      normal: direction,
      biomeId: depth > WADE_DEPTH ? 0 : 5,
      waterDepth: depth,
      waterHeight: wet ? waterRadius - terrainRadius : null,
      waterRadius: wet ? waterRadius : null,
    };
  };
}

function ramp(slope: number) {
  const base = 20_000;
  return (dir: Vec3): GroundHit => {
    const direction = normalize(dir);
    const axis = { x: 0, y: 1, z: 0 };
    const terrainRadius = base + direction.y * 1_500;
    const uphillRaw = sub(axis, scale(direction, dot(axis, direction)));
    const upLen = length(uphillRaw);
    const uphill = upLen > 1e-6 ? scale(uphillRaw, 1 / upLen) : { x: 1, y: 0, z: 0 };
    const normal = normalize(
      add(scale(direction, Math.cos(slope)), scale(uphill, Math.sin(slope))),
    );
    return {
      direction,
      terrainHeight: terrainRadius - base,
      terrainRadius,
      slope,
      normal,
      biomeId: 11,
      waterDepth: 0,
      waterHeight: null,
      waterRadius: null,
    };
  };
}

function moved(before: Vec3, after: Vec3): number {
  return Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z);
}

describe("walker", () => {
  it("stays on the surface for a long walk and keeps look level with local up", () => {
    const radius = 50_000;
    const groundAt = flat(radius);
    const dir = { x: 1, y: 0, z: 0 };
    let state = landBody(scale(dir, radius + 4), { x: 0, y: 0, z: 1 }, groundAt(dir));
    let travelled = 0;
    let previous = state.position;
    for (let step = 0; step < 1_800; step++) {
      state = stepBody(state, { ...idle, forward: 1 }, groundAt);
      const up = normalize(state.position);
      const hit = groundAt(up);
      expect(length(state.position)).toBeGreaterThanOrEqual(hit.terrainRadius + EYE_HEIGHT - 1e-4);
      expect(Math.abs(length(state.position) - (hit.terrainRadius + EYE_HEIGHT))).toBeLessThan(
        0.02,
      );
      expect(state.grounded).toBe(true);
      expect(Math.abs(dot(normalize(state.look), up))).toBeLessThan(0.02);
      travelled += moved(previous, state.position);
      previous = state.position;
    }
    expect(travelled).toBeGreaterThan(200);
    expect(travelled).toBeLessThan(WALK_SPEED * 70);
  });

  it("keeps the eye position in float64 on a large planet", () => {
    const radius = 500_000;
    const groundAt = flat(radius);
    const dir = { x: 0, y: 0, z: 1 };
    let state = landBody(scale(dir, radius + 2), { x: 1, y: 0, z: 0 }, groundAt(dir));
    for (let step = 0; step < 200; step++) {
      state = stepBody(state, { ...idle, forward: 1, dt: 0.01 }, groundAt);
    }
    const eye = length(state.position);
    expect(Math.abs(eye - (radius + EYE_HEIGHT))).toBeLessThan(1e-6);
    expect(Math.abs(Math.fround(radius + EYE_HEIGHT) - (radius + EYE_HEIGHT))).toBeGreaterThan(
      1e-3,
    );
  });

  it("applies gravity along the radius, including above a tilted normal", () => {
    const groundAt = (dir: Vec3): GroundHit => {
      const direction = normalize(dir);
      const tilted = normalize({ x: direction.x + 0.45, y: direction.y, z: direction.z });
      return {
        ...flat(1_000)(dir),
        normal: tilted,
        slope: 0.42,
      };
    };
    let state: BodyState = {
      position: { x: 0, y: 1_300, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      look: { x: 1, y: 0, z: 0 },
      grounded: false,
      swimming: false,
      wading: false,
    };
    const dt = 0.05;
    let airborne = 0;
    for (let step = 0; step < 200 && !state.grounded; step++) {
      const beforeUp = normalize(state.position);
      const before = state.velocity;
      const next = stepBody(state, { ...idle, dt }, groundAt);
      if (!next.grounded) {
        const delta = sub(next.velocity, before);
        const tangent = sub(delta, scale(beforeUp, dot(delta, beforeUp)));
        expect(length(tangent)).toBeLessThan(1e-4);
        expect(dot(delta, beforeUp)).toBeCloseTo(-GRAVITY * dt, 4);
        const normal = groundAt(beforeUp).normal;
        expect(Math.abs(dot(normalize(delta), scale(normal, -1)))).toBeLessThan(0.98);
        airborne += 1;
      }
      state = next;
    }
    expect(airborne).toBeGreaterThan(5);
    expect(state.grounded).toBe(true);
    expect(length(state.position)).toBeGreaterThanOrEqual(1_000 + EYE_HEIGHT - 1e-4);
  });

  it("refuses a steep climb, walks a gentle one, and stays on the ramp", () => {
    const steep = ramp((70 * Math.PI) / 180);
    const dir = { x: 1, y: 0, z: 0 };
    const north = alignLook({ x: 0, y: 1, z: 0 }, dir, 0, 0);
    let blocked = landBody(scale(dir, steep(dir).terrainRadius + 5), north, steep(dir));
    const startY = blocked.position.y;
    for (let step = 0; step < 45; step++) {
      blocked = stepBody(blocked, { ...idle, forward: 1 }, steep);
      const hit = steep(blocked.position);
      expect(length(blocked.position)).toBeGreaterThanOrEqual(
        hit.terrainRadius + EYE_HEIGHT - 0.05,
      );
    }
    expect(blocked.position.y).toBeLessThan(startY);

    const gentle = ramp((18 * Math.PI) / 180);
    let climbing = landBody(scale(dir, gentle(dir).terrainRadius + 5), north, gentle(dir));
    const low = climbing.position.y;
    for (let step = 0; step < 45; step++) {
      climbing = stepBody(climbing, { ...idle, forward: 1 }, gentle);
      const hit = gentle(climbing.position);
      expect(Math.abs(length(climbing.position) - (hit.terrainRadius + EYE_HEIGHT))).toBeLessThan(
        0.05,
      );
    }
    expect(climbing.position.y).toBeGreaterThan(low + 1);
  });

  it("floats on deep water and wades in the shallows", () => {
    const ocean = flat(9_970, 10_000);
    const under = { x: 0, y: 9_980, z: 0 };
    let swimming = landBody(under, { x: 1, y: 0, z: 0 }, ocean(under));
    expect(swimming.swimming).toBe(true);
    for (let step = 0; step < 30; step++) {
      swimming = stepBody(swimming, { ...idle, forward: 1 }, ocean);
      expect(length(swimming.position)).toBeGreaterThanOrEqual(10_000 + SWIM_EYE - 0.02);
      expect(length(swimming.position)).toBeGreaterThan(9_970 + EYE_HEIGHT);
    }

    const shore = flat(1_000, 1_000.6);
    const feet = { x: 1_000, y: 0, z: 0 };
    let wading = landBody(feet, { x: 0, y: 0, z: 1 }, shore(feet));
    expect(wading.wading).toBe(true);
    expect(wading.swimming).toBe(false);
    const before = wading.position;
    for (let step = 0; step < 30; step++) {
      wading = stepBody(wading, { ...idle, forward: 1 }, shore);
    }
    expect(Math.abs(length(wading.position) - (1_000 + EYE_HEIGHT))).toBeLessThan(0.02);
    expect(moved(before, wading.position)).toBeLessThan(WALK_SPEED * 0.7);
    expect(moved(before, wading.position)).toBeGreaterThan(1);
  });

  it("jumps and lands back on the same radius", () => {
    const groundAt = flat(8_000);
    const dir = { x: 0, y: 1, z: 0 };
    let state = landBody(scale(dir, 8_010), { x: 1, y: 0, z: 0 }, groundAt(dir));
    state = stepBody(state, { ...idle, jump: true, dt: 0.05 }, groundAt);
    expect(state.grounded).toBe(false);
    expect(dot(state.velocity, normalize(state.position))).toBeGreaterThan(JUMP_SPEED * 0.5);
    for (let step = 0; step < 80 && !state.grounded; step++) {
      state = stepBody(state, { ...idle, dt: 0.05 }, groundAt);
      expect(length(state.position)).toBeGreaterThanOrEqual(8_000 + EYE_HEIGHT - 1e-4);
    }
    expect(state.grounded).toBe(true);
    expect(Math.abs(length(state.position) - (8_000 + EYE_HEIGHT))).toBeLessThan(0.02);
  });

  it("is deterministic", () => {
    const groundAt = flat(12_000);
    const run = () => {
      let state = landBody(
        { x: 12_000, y: 0, z: 0 },
        { x: 0, y: 0, z: 1 },
        groundAt({ x: 1, y: 0, z: 0 }),
      );
      for (let step = 0; step < 20; step++) {
        state = stepBody(
          state,
          { ...idle, forward: 1, strafe: step % 5 === 0 ? 0.2 : 0, jump: step === 4 },
          groundAt,
        );
      }
      return state;
    };
    expect(run()).toEqual(run());
  });

  it("yaws mouse look around local up", () => {
    const up = normalize({ x: 0.2, y: 0.9, z: -0.1 });
    const look = alignLook({ x: 1, y: 0, z: 0 }, up, 0, 0);
    const turned = alignLook(look, up, 0.4, 0);
    expect(dot(turned, up)).toBeCloseTo(dot(look, up), 5);
    expect(dot(normalize(turned), normalize(look))).toBeLessThan(0.99);
    const pitched = alignLook(look, up, 0, 0.3);
    expect(dot(pitched, up)).toBeGreaterThan(dot(look, up) + 0.1);
  });
});

describe("fly", () => {
  it("moves faster as altitude increases and stops at the surface", () => {
    expect(flySpeed(0)).toBe(8);
    expect(flySpeed(1_000)).toBeGreaterThan(flySpeed(50));
    expect(flySpeed(100_000)).toBeGreaterThan(flySpeed(1_000));
    expect(flySpeed(5_000_000)).toBeLessThanOrEqual(80_000);

    const groundAt = flat(40_000, 40_000);
    const input: FlyInput = { ...idle, vertical: -1, dt: 0.05 };
    let pose = {
      position: { x: 40_025, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      look: { x: -1, y: 0, z: 0 },
    };
    for (let step = 0; step < 80; step++) pose = stepFly(pose, input, groundAt);
    expect(length(pose.position)).toBeGreaterThanOrEqual(40_000 + 1.5 - 1e-4);
    expect(length(pose.position)).toBeLessThan(40_050);
  });
});
