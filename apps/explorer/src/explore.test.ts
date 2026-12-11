import { createPlanet, defaultPlanetParams } from "@planet/engine";
import { describe, expect, it } from "vitest";
import {
  createExploreState,
  formatAltitude,
  formatClock,
  formatExploreHud,
  formatWeather,
  formatSpeed,
  localSolarHours,
  neutralInput,
  spinAxis,
  stepExplore,
} from "./explore";

describe("explore hud", () => {
  it("formats altitude, speed, and solar time", () => {
    expect(formatAltitude(1.7)).toBe("1.7 m");
    expect(formatAltitude(860)).toBe("860 m");
    expect(formatAltitude(110_000)).toBe("110.0 km");
    expect(formatSpeed(4.2)).toBe("4.2 m/s");
    expect(formatSpeed(4_500)).toBe("4.50 km/s");
    expect(formatClock(12)).toBe("12:00");
    expect(formatClock(14.5)).toBe("14:30");
    expect(formatClock(null)).toBe("—");
    expect(
      formatExploreHud({
        mode: "walk",
        altitude: 1.7,
        speed: 4.2,
        biome: "grassland",
        timeOfDay: "09:15",
        weather: "rain 0.40",
      }),
    ).toBe(
      "mode walk\naltitude 1.7 m\nspeed 4.2 m/s\nbiome grassland\ntime 09:15\nweather rain 0.40",
    );
    expect(formatWeather(null)).toBe("none");
    expect(formatWeather({ rain: 0.5, snow: 0, dust: 0.1, fog: 0, storm: 0.6 })).toBe(
      "storm rain 0.50",
    );
    expect(formatWeather({ rain: 0, snow: 0.4, dust: 0, fog: 0, storm: 0 })).toBe("snow 0.40");
  });

  it("reads noon when the sun and the observer share a longitude", () => {
    const axis = spinAxis(0);
    const up = { x: 1, y: 0, z: 0 };
    expect(localSolarHours(up, { x: 1, y: 0, z: 0 }, axis)).toBeCloseTo(12, 5);
    expect(localSolarHours(up, { x: -1, y: 0, z: 0 }, axis)).toBeCloseTo(0, 5);
    expect(localSolarHours({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, axis)).toBeNull();
  });
});

describe("explore modes", () => {
  const planet = createPlanet(defaultPlanetParams());

  it("flies out of orbit, lands within reach, and takes off again", () => {
    const state = createExploreState();
    const orbit = stepExplore(state, planet, neutralInput(1 / 60));
    expect(orbit.mode).toBe("orbit");
    expect(orbit.altitude).toBeGreaterThan(1_000);

    const flying = stepExplore(state, planet, { ...neutralInput(1 / 60), toggleFly: true });
    expect(flying.mode).toBe("fly");
    expect(flying.cameraWorld.x).toBeCloseTo(orbit.cameraWorld.x, 4);

    const unit = 1 / Math.hypot(flying.cameraWorld.x, flying.cameraWorld.y, flying.cameraWorld.z);
    state.fly.position = {
      x: flying.cameraWorld.x * unit * (planet.params.radius + 30),
      y: flying.cameraWorld.y * unit * (planet.params.radius + 30),
      z: flying.cameraWorld.z * unit * (planet.params.radius + 30),
    };
    const landed = stepExplore(state, planet, { ...neutralInput(1 / 60), land: true });
    expect(["walk", "wade", "swim"]).toContain(landed.mode);
    expect(landed.altitude).toBeLessThan(3);
    expect(landed.altitude).toBeGreaterThan(0.1);

    const airborne = stepExplore(state, planet, { ...neutralInput(1 / 60), toggleFly: true });
    expect(airborne.mode).toBe("fly");
    expect(airborne.altitude).toBeGreaterThan(landed.altitude + 2);

    const returned = stepExplore(state, planet, { ...neutralInput(1 / 30), land: true });
    expect(returned.mode === "walk" || returned.mode === "wade" || returned.mode === "swim").toBe(
      true,
    );
    const start = returned.cameraWorld;
    let walked = returned;
    for (let step = 0; step < 40; step++) {
      walked = stepExplore(state, planet, { ...neutralInput(1 / 30), forward: 1 });
      expect(walked.altitude).toBeGreaterThan(0.05);
      expect(walked.altitude).toBeLessThan(20);
    }
    const travel = Math.hypot(
      walked.cameraWorld.x - start.x,
      walked.cameraWorld.y - start.y,
      walked.cameraWorld.z - start.z,
    );
    expect(travel).toBeGreaterThan(2);
  });
});
