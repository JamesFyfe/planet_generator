import type { GroundHit } from "./ground";
import type { Vec3 } from "./noise/domainWarp";
import { add, clamp, cross, dot, length, normalize, scale, sub } from "./vec3";

/** Eye height above the terrain the camera occupies while walking, meters. */
export const EYE_HEIGHT = 1.7;
export const WALK_SPEED = 4.2;
export const SPRINT_SPEED = 8.4;
export const JUMP_SPEED = 4.6;
export const GRAVITY = 9.81;
/** Steeper than this, walking uphill is rejected and the body slides. */
export const MAX_WALK_SLOPE = (46 * Math.PI) / 180;
/** At or below this depth the feet stay on the bed. Deeper water is a swim. */
export const WADE_DEPTH = 1.15;
/** Eyes above the water surface while swimming. */
export const SWIM_EYE = 0.32;
export const SWIM_SPEED = 1.8;
export const WADE_SPEED = 2.2;
/** Fly mode stops this far above the terrain or the water, meters. */
export const FLY_CLEARANCE = 1.5;
/** Land is accepted when the eye is within this many meters of the surface. */
export const LAND_ALTITUDE = 120;
export const MAX_FLY_SPEED = 80_000;

const PITCH_LIMIT = (89 * Math.PI) / 180;
const STICK_HEIGHT = 0.55;
const MAX_DT = 0.05;
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };

export interface BodyState {
  /** Planet-centered eye position, meters, kept in float64. */
  position: Vec3;
  /** Planet-centered velocity, meters per second. */
  velocity: Vec3;
  /** Unit look direction in planet space. */
  look: Vec3;
  grounded: boolean;
  swimming: boolean;
  wading: boolean;
}

export interface BodyInput {
  /** -1..1, along the look heading on the local tangent plane. */
  forward: number;
  /** -1..1, to the local right. */
  strafe: number;
  /** Edge-triggered. Holding it is the caller's choice. */
  jump: boolean;
  sprint: boolean;
  /** Radians to yaw around local up this step. */
  lookYaw: number;
  /** Radians to pitch this step. Positive looks up. */
  lookPitch: number;
  dt: number;
}

export interface FlyPose {
  position: Vec3;
  velocity: Vec3;
  look: Vec3;
}

export interface FlyInput extends BodyInput {
  /** +1 along local up, -1 toward the planet. */
  vertical: number;
}

interface Support {
  radius: number;
  swimming: boolean;
  wading: boolean;
}

/**
 * Meters per second. Near the ground this stays a walking pace. Higher up it
 * grows so a descent from orbit does not take an hour, and it is capped so a
 * bad altitude cannot run away.
 */
export function flySpeed(altitude: number): number {
  const alt = Number.isFinite(altitude) ? Math.max(0, altitude) : 0;
  const scaled = 8 * (1 + alt / 48) ** 0.82;
  return Math.min(MAX_FLY_SPEED, Math.max(8, scaled));
}

/** Height of the eye above the surface it cannot pass through. */
export function altitudeAboveSurface(position: Vec3, ground: GroundHit): number {
  const floor = Math.max(ground.terrainRadius, ground.waterRadius ?? Number.NEGATIVE_INFINITY);
  return length(position) - floor;
}

export function landBody(position: Vec3, look: Vec3, ground: GroundHit): BodyState {
  const from = directionOf(position);
  const support = supportOf(ground);
  return {
    position: scale(ground.direction, support.radius),
    velocity: ZERO,
    look: alignLook(transportLook(look, from, ground.direction), ground.direction, 0, 0),
    grounded: true,
    swimming: support.swimming,
    wading: support.wading,
  };
}

/** Lift clear of the walk surface so fly mode does not start inside the ground. */
export function takeoffFly(body: BodyState): FlyPose {
  const up = directionOf(body.position);
  return {
    position: add(body.position, scale(up, 3)),
    velocity: ZERO,
    look: body.look,
  };
}

/**
 * One walking step. Gravity is radial. The ground function is the only
 * collision source: the body is pinned to that radius and never integrated
 * below it, including while a chunk mesh is still loading.
 */
export function stepBody(
  state: BodyState,
  input: BodyInput,
  groundAt: (direction: Vec3) => GroundHit,
): BodyState {
  const dt = Math.min(MAX_DT, Math.max(0, input.dt));
  const up = directionOf(state.position);
  const look = alignLook(state.look, up, input.lookYaw, input.lookPitch);
  if (!(dt > 0)) {
    return { ...state, look };
  }

  const here = groundAt(up);
  const support = supportOf(here);
  const { heading, right } = viewAxes(look, up);
  let wish = add(
    scale(heading, clamp(input.forward, -1, 1)),
    scale(right, clamp(input.strafe, -1, 1)),
  );
  const wishLength = length(wish);
  if (wishLength > 1) wish = scale(wish, 1 / wishLength);

  const uphill = projectOnPlane(here.normal, up);
  const uphillLength = length(uphill);
  const steep = here.slope > MAX_WALK_SLOPE && uphillLength > 1e-4 && !support.swimming;
  if (steep && state.grounded) {
    const upDir = scale(uphill, 1 / uphillLength);
    const climb = dot(wish, upDir);
    if (climb > 0) wish = sub(wish, scale(upDir, climb));
  }

  let speed = input.sprint ? SPRINT_SPEED : WALK_SPEED;
  if (support.swimming) speed = SWIM_SPEED;
  else if (support.wading) speed = WADE_SPEED;
  const target = scale(wish, speed * Math.min(1, length(wish)));

  const radialSpeed = dot(state.velocity, up);
  let tangential = projectOnPlane(state.velocity, up);
  const accel = state.grounded || support.swimming ? 48 : 10;
  tangential = approach(tangential, target, accel * dt);
  if (steep && state.grounded) {
    const downhill = scale(uphill, -1 / uphillLength);
    tangential = add(tangential, scale(downhill, GRAVITY * Math.sin(here.slope) * dt));
  }

  const jumping = input.jump && state.grounded && !support.swimming && !steep;
  let nextRadial = radialSpeed;
  if (support.swimming) {
    const error = support.radius - length(state.position);
    nextRadial += (error * 14 - nextRadial * 5) * dt;
    if (input.jump) nextRadial = Math.max(nextRadial, 1.2);
  } else if (jumping) {
    nextRadial = JUMP_SPEED;
  } else if (!state.grounded) {
    nextRadial -= GRAVITY * dt;
  } else {
    nextRadial = 0;
  }

  const velocity = add(tangential, scale(up, nextRadial));
  let position = add(state.position, scale(velocity, dt));
  if (length(position) < 1) position = scale(up, 1);
  const nextUp = directionOf(position);
  const carried = alignLook(transportLook(look, up, nextUp), nextUp, 0, 0);
  return resolveBody(position, velocity, carried, groundAt(nextUp), state.grounded && !jumping);
}

/**
 * Free flight. Speed follows altitude. The same ground query blocks the
 * camera from entering the terrain or the water.
 */
export function stepFly(
  pose: FlyPose,
  input: FlyInput,
  groundAt: (direction: Vec3) => GroundHit,
): FlyPose {
  const dt = Math.min(MAX_DT, Math.max(0, input.dt));
  const up = directionOf(pose.position);
  const look = alignLook(pose.look, up, input.lookYaw, input.lookPitch);
  if (!(dt > 0)) return { ...pose, look };

  const here = groundAt(up);
  const altitude = Math.max(0, altitudeAboveSurface(pose.position, here));
  const speed = flySpeed(altitude) * (input.sprint ? 3 : 1);
  const { right } = viewAxes(look, up);
  const wish = add(
    add(scale(look, clamp(input.forward, -1, 1)), scale(right, clamp(input.strafe, -1, 1))),
    scale(up, clamp(input.vertical, -1, 1)),
  );
  const wishLength = length(wish);
  const velocity =
    wishLength > 1e-6 ? scale(wish, (speed * Math.min(1, wishLength)) / wishLength) : ZERO;
  let position = add(pose.position, scale(velocity, dt));
  if (length(position) < 1) position = scale(up, 1);
  const nextUp = directionOf(position);
  const carried = alignLook(transportLook(look, up, nextUp), nextUp, 0, 0);
  const there = groundAt(nextUp);
  const floor =
    Math.max(there.terrainRadius, there.waterRadius ?? Number.NEGATIVE_INFINITY) + FLY_CLEARANCE;
  if (length(position) < floor) position = scale(nextUp, floor);
  return { position, velocity, look: carried };
}

function resolveBody(
  position: Vec3,
  velocity: Vec3,
  look: Vec3,
  ground: GroundHit,
  stick: boolean,
): BodyState {
  const up = ground.direction;
  const support = supportOf(ground);
  let radius = length(position);
  let radialVel = dot(velocity, up);
  let grounded = false;
  let swimming = false;
  let wading = false;

  if (support.swimming) {
    swimming = true;
    const surface = support.radius;
    // The water sample is continuous, so sticking to it does not pop.
    if (radius < surface || (stick && radialVel <= 0.4 && radius - surface < STICK_HEIGHT)) {
      radius = Math.max(radius, surface);
      if (radius - surface < STICK_HEIGHT) radius = surface;
      if (radialVel < 0) radialVel = 0;
    }
    grounded = Math.abs(radius - surface) <= 0.05;
  } else {
    const stand = support.radius;
    // A fast step can cross the bed. Snap back up instead of tunneling.
    if (radius < stand || (stick && radialVel <= 0.15 && radius - stand < STICK_HEIGHT)) {
      radius = stand;
      if (radialVel < 0 || stick) radialVel = 0;
      grounded = true;
    }
    wading = grounded && ground.waterDepth > 0.2;
  }

  const resolved = scale(up, radius);
  const resolvedVelocity = add(projectOnPlane(velocity, up), scale(up, radialVel));
  return {
    position: resolved,
    velocity: resolvedVelocity,
    look,
    grounded,
    swimming,
    wading,
  };
}

function supportOf(ground: GroundHit): Support {
  if (ground.waterRadius !== null && ground.waterDepth > WADE_DEPTH) {
    return { radius: ground.waterRadius + SWIM_EYE, swimming: true, wading: false };
  }
  return {
    radius: ground.terrainRadius + EYE_HEIGHT,
    swimming: false,
    wading: ground.waterDepth > 0.2,
  };
}

function directionOf(position: Vec3): Vec3 {
  const magnitude = length(position);
  if (!Number.isFinite(magnitude) || magnitude < 1e-8) return { x: 0, y: 1, z: 0 };
  return scale(position, 1 / magnitude);
}

function projectOnPlane(value: Vec3, normal: Vec3): Vec3 {
  return sub(value, scale(normal, dot(value, normal)));
}

function approach(current: Vec3, target: Vec3, maxDelta: number): Vec3 {
  const delta = sub(target, current);
  const distance = length(delta);
  if (distance <= maxDelta || distance < 1e-8) return target;
  return add(current, scale(delta, maxDelta / distance));
}

function rotateAround(value: Vec3, axis: Vec3, angle: number): Vec3 {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const along = dot(value, axis);
  const crossed = cross(axis, value);
  return add(add(scale(value, cos), scale(crossed, sin)), scale(axis, along * (1 - cos)));
}

function fallbackHeading(up: Vec3): Vec3 {
  const reference = Math.abs(up.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  return normalize(cross(reference, up));
}

function viewAxes(look: Vec3, up: Vec3): { heading: Vec3; right: Vec3 } {
  const horizontal = projectOnPlane(look, up);
  const heading = length(horizontal) > 1e-4 ? normalize(horizontal) : fallbackHeading(up);
  return { heading, right: normalize(cross(heading, up)) };
}

/** Yaw around local up, then pitch around local right. Pitch stays short of a flip. */
export function alignLook(look: Vec3, up: Vec3, yawDelta: number, pitchDelta: number): Vec3 {
  const safeLook = length(look) > 1e-6 ? normalize(look) : fallbackHeading(up);
  const horizontal = projectOnPlane(safeLook, up);
  let heading = length(horizontal) > 1e-5 ? normalize(horizontal) : fallbackHeading(up);
  let pitch = Math.asin(clamp(dot(safeLook, up), -1, 1));
  if (Math.abs(yawDelta) > 1e-8) heading = rotateAround(heading, up, yawDelta);
  pitch = clamp(pitch + pitchDelta, -PITCH_LIMIT, PITCH_LIMIT);
  return normalize(add(scale(heading, Math.cos(pitch)), scale(up, Math.sin(pitch))));
}

/** Carry the look vector onto a new radial up without rolling the horizon. */
export function transportLook(look: Vec3, fromUp: Vec3, toUp: Vec3): Vec3 {
  const axis = cross(fromUp, toUp);
  const sin = length(axis);
  const cos = clamp(dot(fromUp, toUp), -1, 1);
  if (sin < 1e-10) return cos > 0 ? look : scale(look, -1);
  return rotateAround(look, scale(axis, 1 / sin), Math.atan2(sin, cos));
}
