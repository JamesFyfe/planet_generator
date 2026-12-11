import {
  LAND_ALTITUDE,
  altitudeAboveSurface,
  landBody,
  queryGround,
  stepBody,
  stepFly,
  takeoffFly,
  effectiveSeaLevel,
  terrainRelief,
  waterSurface,
} from "@planet/engine";
import type { BodyState, FlyPose, Planet, Vec3 } from "@planet/engine";
import { ORBIT_POLE_LIMIT, pitchedLook, spherical, surfacePitch, viewUp } from "./orbit";

const ORBIT_RADIUS_SCALE = 3.2;
const MAX_RADIUS_SCALE = 6;
const SURFACE_CLEARANCE_M = 40;

export interface OrbitView {
  theta: number;
  phi: number;
  distance: number;
  glance: Vec3 | null;
  /** Null follows altitude. A number holds the horizon pitch. */
  pitchOverride: number | null;
}

export interface ExploreState {
  mode: "orbit" | "fly" | "walk";
  boundRadius: number;
  orbit: OrbitView;
  fly: FlyPose;
  body: BodyState;
  lastPosition: Vec3 | null;
}

export interface ControlInput {
  forward: number;
  strafe: number;
  vertical: number;
  jump: boolean;
  sprint: boolean;
  lookYaw: number;
  lookPitch: number;
  dt: number;
  /** F. From orbit or walk this enters fly. From fly it returns to orbit. */
  toggleFly: boolean;
  /** G. Lands when the eye is close to the surface. */
  land: boolean;
}

export interface ExploreFrame {
  cameraWorld: Vec3;
  look: Vec3;
  up: Vec3;
  speed: number;
  altitude: number;
  biomeId: number;
  /** `orbit`, `fly`, `walk`, `wade`, or `swim`. */
  mode: string;
  slope: number;
  grounded: boolean;
  swimming: boolean;
  wading: boolean;
  /** Planet-centered radius of the surface under the camera. Drives LOD. */
  groundRadius: number;
}

const ZERO: Vec3 = { x: 0, y: 0, z: 0 };

export function createExploreState(): ExploreState {
  return {
    mode: "orbit",
    boundRadius: 0,
    orbit: {
      theta: 0.75,
      phi: 0.95,
      distance: -1,
      glance: null,
      pitchOverride: null,
    },
    fly: { position: { x: 0, y: 0, z: 1 }, velocity: ZERO, look: { x: 0, y: 0, z: -1 } },
    body: {
      position: { x: 0, y: 0, z: 1 },
      velocity: ZERO,
      look: { x: 0, y: 0, z: -1 },
      grounded: false,
      swimming: false,
      wading: false,
    },
    lastPosition: null,
  };
}

export function neutralInput(dt = 0): ControlInput {
  return {
    forward: 0,
    strafe: 0,
    vertical: 0,
    jump: false,
    sprint: false,
    lookYaw: 0,
    lookPitch: 0,
    dt,
    toggleFly: false,
    land: false,
  };
}

/**
 * Local solar hour in `[0, 24)`. Noon is 12, when the sun and the observer
 * share a longitude. Null at a pole, where that longitude is undefined.
 */
export function localSolarHours(up: Vec3, sun: Vec3, axis: Vec3): number | null {
  const upFlat = reject(up, axis);
  const sunFlat = reject(sun, axis);
  if (hypot(upFlat) < 1e-3 || hypot(sunFlat) < 1e-3) return null;
  const u = unit(upFlat);
  const s = unit(sunFlat);
  const angle = Math.atan2(dot(axis, cross(s, u)), dot(s, u));
  const hours = 12 + (angle * 24) / (Math.PI * 2);
  return ((hours % 24) + 24) % 24;
}

export function spinAxis(tiltDegrees: number): Vec3 {
  const tilt = (tiltDegrees * Math.PI) / 180;
  return { x: Math.sin(tilt), y: Math.cos(tilt), z: 0 };
}

export function formatAltitude(meters: number): string {
  if (!Number.isFinite(meters)) return "—";
  const sign = meters < 0 ? "-" : "";
  const abs = Math.abs(meters);
  if (abs >= 10_000) return `${sign}${(abs / 1000).toFixed(1)} km`;
  if (abs >= 100) return `${sign}${abs.toFixed(0)} m`;
  return `${sign}${abs.toFixed(1)} m`;
}

export function formatSpeed(metersPerSecond: number): string {
  if (!Number.isFinite(metersPerSecond)) return "—";
  const speed = Math.max(0, metersPerSecond);
  if (speed >= 1_000) return `${(speed / 1000).toFixed(2)} km/s`;
  return `${speed.toFixed(1)} m/s`;
}

export function formatClock(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours)) return "—";
  const wrapped = ((hours % 24) + 24) % 24;
  const hour = Math.floor(wrapped);
  const minute = Math.floor((wrapped - hour) * 60) % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function formatWeather(
  weather: {
    rain: number;
    snow: number;
    dust: number;
    fog: number;
    storm: number;
  } | null,
): string {
  if (!weather) return "none";
  const storm = weather.storm > 0.45 ? "storm " : "";
  if (weather.fog > 0.55 && weather.rain < 0.25 && weather.snow < 0.08 && weather.dust < 0.2) {
    return `fog ${weather.fog.toFixed(2)}`;
  }
  if (weather.dust > 0.28 && weather.dust >= weather.rain && weather.dust >= weather.snow) {
    return `${storm}dust ${weather.dust.toFixed(2)}`;
  }
  if (weather.snow > 0.04 && weather.snow >= weather.rain) {
    return `${storm}snow ${weather.snow.toFixed(2)}`;
  }
  if (weather.rain > 0.04) return `${storm}rain ${weather.rain.toFixed(2)}`;
  if (weather.fog > 0.22) return `fog ${weather.fog.toFixed(2)}`;
  return "clear";
}

export function formatExploreHud(parts: {
  mode: string;
  altitude: number;
  speed: number;
  biome: string;
  timeOfDay: string;
  weather: string;
}): string {
  return [
    `mode ${parts.mode}`,
    `altitude ${formatAltitude(parts.altitude)}`,
    `speed ${formatSpeed(parts.speed)}`,
    `biome ${parts.biome}`,
    `time ${parts.timeOfDay}`,
    `weather ${parts.weather}`,
  ].join("\n");
}

/**
 * Orbit, free-fly, and walk share one planet-centered pose. The scene keeps
 * the three.js camera at the origin and passes `cameraWorld` through in float64.
 */
export function stepExplore(
  state: ExploreState,
  planet: Planet,
  input: ControlInput,
): ExploreFrame {
  rescale(state, planet.params.radius);
  const dt = Math.min(0.05, Math.max(0, input.dt));
  const moved = { ...input, dt };

  if (state.mode === "orbit") {
    const pose = orbitPose(state.orbit, planet);
    let landed = false;
    if (moved.land) landed = tryLand(state, planet, pose.cameraWorld, pose.look);
    if (moved.toggleFly && !landed) enterFly(state, pose.cameraWorld, pose.look);
  } else if (state.mode === "fly") {
    state.fly = stepFly(state.fly, moved, (dir) => queryGround(planet, dir));
    let landed = false;
    if (moved.land) landed = tryLand(state, planet, state.fly.position, state.fly.look);
    if (moved.toggleFly && !landed) enterOrbit(state, state.fly.position, state.fly.look);
  } else {
    state.body = stepBody(state.body, moved, (dir) => queryGround(planet, dir));
    if (moved.toggleFly) {
      state.fly = takeoffFly(state.body);
      state.mode = "fly";
    }
  }

  const frame = frameOf(state, planet);
  const speed =
    state.lastPosition && dt > 0 ? hypot(sub(frame.cameraWorld, state.lastPosition)) / dt : 0;
  state.lastPosition = frame.cameraWorld;
  return { ...frame, speed };
}

function frameOf(state: ExploreState, planet: Planet): Omit<ExploreFrame, "speed"> {
  if (state.mode === "fly") {
    const ground = queryGround(planet, state.fly.position);
    return {
      cameraWorld: state.fly.position,
      look: state.fly.look,
      up: ground.direction,
      altitude: altitudeAboveSurface(state.fly.position, ground),
      biomeId: ground.biomeId,
      mode: "fly",
      slope: ground.slope,
      grounded: false,
      swimming: false,
      wading: false,
      groundRadius: Math.max(ground.terrainRadius, ground.waterRadius ?? 0),
    };
  }
  if (state.mode === "walk") {
    const ground = queryGround(planet, state.body.position);
    const mode = state.body.swimming ? "swim" : state.body.wading ? "wade" : "walk";
    return {
      cameraWorld: state.body.position,
      look: state.body.look,
      up: ground.direction,
      altitude: altitudeAboveSurface(state.body.position, ground),
      biomeId: ground.biomeId,
      mode,
      slope: ground.slope,
      grounded: state.body.grounded,
      swimming: state.body.swimming,
      wading: state.body.wading,
      groundRadius: Math.max(ground.terrainRadius, ground.waterRadius ?? 0),
    };
  }
  const pose = orbitPose(state.orbit, planet);
  return {
    cameraWorld: pose.cameraWorld,
    look: pose.look,
    up: pose.up,
    altitude: pose.altitude,
    biomeId: pose.biomeId,
    mode: "orbit",
    slope: 0,
    grounded: false,
    swimming: false,
    wading: false,
    groundRadius: pose.groundRadius,
  };
}

function tryLand(state: ExploreState, planet: Planet, position: Vec3, look: Vec3): boolean {
  const ground = queryGround(planet, position);
  if (altitudeAboveSurface(position, ground) > LAND_ALTITUDE) return false;
  state.body = landBody(position, look, ground);
  state.mode = "walk";
  return true;
}

function enterFly(state: ExploreState, position: Vec3, look: Vec3): void {
  state.fly = { position, velocity: ZERO, look };
  state.mode = "fly";
}

function enterOrbit(state: ExploreState, position: Vec3, look: Vec3): void {
  const distance = hypot(position);
  if (distance > 1) {
    const up = scale(position, 1 / distance);
    const phi = Math.acos(clamp(up.y, -1, 1));
    state.orbit.theta = Math.atan2(position.z, position.x);
    state.orbit.phi = clamp(phi, ORBIT_POLE_LIMIT, Math.PI - ORBIT_POLE_LIMIT);
    state.orbit.distance = distance;
    const horizontal = reject(look, up);
    if (hypot(horizontal) > 1e-4) state.orbit.glance = unit(horizontal);
    const pitch = Math.asin(clamp(dot(look, up), -1, 1));
    state.orbit.pitchOverride = clamp((pitch + Math.PI / 2) / (Math.PI / 2), 0, 1);
  }
  state.mode = "orbit";
}

function orbitPose(
  orbit: OrbitView,
  planet: Planet,
): {
  cameraWorld: Vec3;
  look: Vec3;
  up: Vec3;
  altitude: number;
  biomeId: number;
  groundRadius: number;
} {
  const radius = planet.params.radius;
  const unitDir = spherical(1, orbit.theta, orbit.phi);
  const sample = planet.sample(unitDir);
  const water = waterSurface(sample, effectiveSeaLevel(planet.params));
  const support = water.height === null ? sample.height : Math.max(sample.height, water.height);
  const ground = radius + support;
  const relief = terrainRelief(planet.params);
  const maxDistance = radius * MAX_RADIUS_SCALE + relief;
  orbit.distance = Math.min(maxDistance, Math.max(ground + SURFACE_CLEARANCE_M, orbit.distance));
  const cameraWorld = spherical(orbit.distance, orbit.theta, orbit.phi);
  const altitude = orbit.distance - ground;
  const pitch = orbit.pitchOverride ?? surfacePitch(altitude, radius);
  const screenUp = viewUp(unitDir.x, unitDir.y, unitDir.z);
  const aimed = pitchedLook(unitDir, screenUp, pitch, orbit.glance);
  return {
    cameraWorld,
    look: aimed.look,
    up: aimed.up,
    altitude,
    biomeId: sample.biomeId,
    groundRadius: ground,
  };
}

function rescale(state: ExploreState, radius: number): void {
  if (!(radius > 0)) return;
  if (state.boundRadius === 0) {
    state.boundRadius = radius;
    if (state.orbit.distance < 0) state.orbit.distance = radius * ORBIT_RADIUS_SCALE;
    return;
  }
  if (state.boundRadius === radius) return;
  const factor = radius / state.boundRadius;
  state.boundRadius = radius;
  state.orbit.distance *= factor;
  state.fly.position = scale(state.fly.position, factor);
  state.body.position = scale(state.body.position, factor);
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function scale(v: Vec3, factor: number): Vec3 {
  return { x: v.x * factor, y: v.y * factor, z: v.z * factor };
}

function hypot(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

function unit(v: Vec3): Vec3 {
  const magnitude = hypot(v);
  return magnitude > 0 ? scale(v, 1 / magnitude) : { x: 0, y: 1, z: 0 };
}

function reject(value: Vec3, normal: Vec3): Vec3 {
  return sub(value, scale(normal, dot(value, normal)));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
