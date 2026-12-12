import type { Vec3 } from "@planet/engine";

interface HeightSample {
  height: number;
  seaRelativeHeight: number;
}
import { sunDirection } from "@planet/renderer";
import { spherical } from "./orbit";

export interface ShotPose {
  theta: number;
  phi: number;
  distance: number;
  glance: Vec3;
  pitch: number;
  timeSeconds: number;
}

const POLE = 0.05;

function dot(a: Vec3, b: Vec3): Vec3["x"] {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

export function orbitAngles(dir: Vec3): { theta: number; phi: number } {
  const n = normalize(dir);
  const phi = Math.min(Math.PI - POLE, Math.max(POLE, Math.acos(Math.min(1, Math.max(-1, n.y)))));
  return { theta: Math.atan2(n.z, n.x), phi };
}

function tangentToward(radial: Vec3, hint: Vec3): Vec3 {
  return normalize({
    x: hint.x - radial.x * dot(radial, hint),
    y: hint.y - radial.y * dot(radial, hint),
    z: hint.z - radial.z * dot(radial, hint),
  });
}

/** Land on the terminator, looking along the sun so the horizon glow is in frame. */
export function findSunsetPose(
  sample: (dir: Vec3) => HeightSample,
  radius: number,
  tilt: number,
  periodHours: number,
): ShotPose {
  const timeSeconds = periodHours * 3600 * 0.18;
  const sun = sunDirection(tilt, periodHours, timeSeconds);
  let best: { dir: Vec3; score: number; height: number } | null = null;
  for (let j = 2; j < 36; j++) {
    const phi = (j / 36) * Math.PI;
    for (let i = 0; i < 64; i++) {
      const theta = (i / 64) * Math.PI * 2;
      const dir = spherical(1, theta, phi);
      const hit = sample(dir);
      if (hit.seaRelativeHeight < 60 || hit.seaRelativeHeight > 800) continue;
      // A few degrees above the horizon. Exactly on it leaves the ground
      // unlit and hides the reddened band behind the terrain silhouette.
      const score = Math.abs(dot(dir, sun) - 0.14);
      if (!best || score < best.score) best = { dir, score, height: hit.height };
    }
  }
  const dir = best?.dir ?? { x: 1, y: 0, z: 0 };
  const angles = orbitAngles(dir);
  return {
    ...angles,
    distance: radius + (best?.height ?? 0) + 70,
    glance: tangentToward(dir, sun),
    pitch: 1,
    timeSeconds,
  };
}

/**
 * Shallow water with land a short walk away, in daylight, pitched so the
 * near water and the shore share the frame. The camera stays above sea
 * level even when the sample itself is wet.
 */
export function findShorePose(
  sample: (dir: Vec3) => HeightSample,
  radius: number,
  timeSeconds: number,
  tiltDegrees = 23.4,
  periodHours = 24,
): ShotPose {
  let best: {
    dir: Vec3;
    score: number;
    height: number;
    sea: number;
    glance: Vec3;
  } | null = null;
  const rows = 48;
  const cols = 96;
  const step = 0.02;
  for (let j = 2; j < rows - 1; j++) {
    const phi = (j / rows) * Math.PI;
    if (phi < 0.55 || phi > Math.PI - 0.55) continue;
    for (let i = 0; i < cols; i++) {
      const theta = (i / cols) * Math.PI * 2;
      const dir = spherical(1, theta, phi);
      const here = sample(dir);
      if (here.seaRelativeHeight < -70 || here.seaRelativeHeight > -8) continue;
      const east = sample(spherical(1, theta + step, phi));
      const north = sample(spherical(1, theta, Math.min(phi + step, Math.PI - POLE)));
      const eastDry = east.seaRelativeHeight > 4;
      const northDry = north.seaRelativeHeight > 4;
      if (!eastDry && !northDry) continue;
      const glanceDir = eastDry
        ? spherical(1, theta + step, phi)
        : spherical(1, theta, Math.min(phi + step, Math.PI - POLE));
      const dryHeight = eastDry ? east.seaRelativeHeight : north.seaRelativeHeight;
      const score = Math.abs(here.seaRelativeHeight + 6) - Math.min(dryHeight, 40);
      if (!best || score < best.score) {
        best = {
          dir,
          score,
          height: here.height,
          sea: here.height - here.seaRelativeHeight,
          glance: glanceDir,
        };
      }
    }
  }
  const dir = best?.dir ?? { x: 0, y: 0, z: 1 };
  const sea = best?.sea ?? 0;
  const surface = Math.max(best?.height ?? 0, sea);
  let daytime = timeSeconds;
  let bestElev = -2;
  const period = periodHours * 3600;
  for (let stepIndex = 0; stepIndex < 24; stepIndex++) {
    const time = (stepIndex / 24) * period;
    const sun = sunDirection(tiltDegrees, periodHours, time);
    const elev = dir.x * sun.x + dir.y * sun.y + dir.z * sun.z;
    if (elev > bestElev) {
      bestElev = elev;
      daytime = time;
    }
  }
  const angles = orbitAngles(dir);
  return {
    ...angles,
    distance: radius + surface + 220,
    glance: tangentToward(dir, best?.glance ?? { x: dir.z, y: 0, z: -dir.x }),
    pitch: 0.28,
    timeSeconds: daytime,
  };
}

export interface FieldSample {
  height: number;
  score: number;
  glance: Vec3;
}

/**
 * Highest-scoring sample on a fixed latitude/longitude grid, in daylight.
 * River, lake, and glacier frames all use this so the shot does not depend
 * on where the camera happened to be.
 */
export function findFieldPose(
  sample: (dir: Vec3) => FieldSample,
  radius: number,
  clearance: number,
  tiltDegrees = 23.4,
  periodHours = 24,
  pitch = 0.62,
  rows = 28,
  cols = 56,
): ShotPose {
  let best: { dir: Vec3; score: number; height: number; glance: Vec3 } | null = null;
  for (let j = 1; j < rows - 1; j++) {
    const phi = (j / rows) * Math.PI;
    for (let i = 0; i < cols; i++) {
      const theta = (i / cols) * Math.PI * 2;
      const dir = spherical(1, theta, phi);
      const here = sample(dir);
      if (!(here.score > (best?.score ?? 0))) continue;
      best = { dir, score: here.score, height: here.height, glance: here.glance };
    }
  }
  const dir = best?.dir ?? { x: 1, y: 0, z: 0 };
  let daytime = periodHours * 3600 * 0.3;
  let bestElev = -2;
  const period = periodHours * 3600;
  for (let stepIndex = 0; stepIndex < 24; stepIndex++) {
    const time = (stepIndex / 24) * period;
    const sun = sunDirection(tiltDegrees, periodHours, time);
    const elev = dir.x * sun.x + dir.y * sun.y + dir.z * sun.z;
    if (elev > bestElev) {
      bestElev = elev;
      daytime = time;
    }
  }
  const hint = best?.glance ?? { x: dir.z, y: 0, z: -dir.x };
  const glance = Math.hypot(hint.x, hint.y, hint.z) > 1e-4 ? hint : { x: dir.z, y: 0, z: -dir.x };
  return {
    ...orbitAngles(dir),
    distance: radius + (best?.height ?? 0) + clearance,
    glance: tangentToward(dir, glance),
    pitch,
    timeSeconds: daytime,
  };
}

interface CoverSample {
  height: number;
  seaRelativeHeight: number;
  biomeId: number;
}

/** Temperate/grass, boreal clearing, tundra edge, savanna mosaic. */
const COVER_PAIRS = new Set(["2:3", "3:5", "4:5", "5:6"]);
const MOSAIC_BIOMES = new Set([2, 3, 4, 5, 6]);

function coverKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function coverPreference(key: string): number {
  if (key === "4:5") return 4;
  if (key === "3:5" || key === "2:3") return 3;
  if (key === "5:6") return 2;
  return 0;
}

export interface BiomePairPose extends ShotPose {
  biomeId: number;
  otherBiomeId: number;
}

function offsetDirection(theta: number, phi: number, east: number, north: number): Vec3 {
  return spherical(1, theta + east, Math.min(Math.PI - POLE, Math.max(POLE, phi + north)));
}

/**
 * A couple of kilometers up, looking down across two inland covers.
 * The grid is fixed, so the same planet frames the same patch.
 */
export function findBiomePairPose(
  sample: (dir: Vec3) => CoverSample,
  radius: number,
  tiltDegrees = 23.4,
  periodHours = 24,
): BiomePairPose | null {
  const rows = 36;
  const cols = 72;
  const near = 1_400 / Math.max(radius, 1);
  let best: {
    dir: Vec3;
    score: number;
    height: number;
    glance: Vec3;
    biomeId: number;
    otherBiomeId: number;
  } | null = null;
  for (let j = 2; j < rows - 2; j++) {
    const phi = (j / rows) * Math.PI;
    for (let i = 0; i < cols; i++) {
      const theta = (i / cols) * Math.PI * 2;
      const dir = spherical(1, theta, phi);
      const here = sample(dir);
      if (here.seaRelativeHeight < 160 || here.seaRelativeHeight > 1_100) continue;
      if (!MOSAIC_BIOMES.has(here.biomeId)) continue;
      const far = 4_500 / Math.max(radius, 1);
      let inland = true;
      for (let k = 0; k < 8; k++) {
        const angle = (k / 8) * Math.PI * 2;
        const hit = sample(
          offsetDirection(theta, phi, Math.cos(angle) * far, Math.sin(angle) * far),
        );
        if (hit.seaRelativeHeight < 80) {
          inland = false;
          break;
        }
      }
      if (!inland) continue;
      const counts = new Map<number, { count: number; dir: Vec3 }>();
      let rough = 0;
      for (let k = 0; k < 12; k++) {
        const angle = (k / 12) * Math.PI * 2;
        const neighbor = offsetDirection(
          theta,
          phi,
          Math.cos(angle) * near,
          Math.sin(angle) * near,
        );
        const hit = sample(neighbor);
        rough = Math.max(rough, Math.abs(hit.seaRelativeHeight - here.seaRelativeHeight));
        if (hit.seaRelativeHeight < 120) {
          inland = false;
          break;
        }
        const entry = counts.get(hit.biomeId) ?? { count: 0, dir: neighbor };
        entry.count += 1;
        counts.set(hit.biomeId, entry);
      }
      if (!inland || rough > 380) continue;
      let otherId = -1;
      let otherCount = 0;
      let glance: Vec3 | null = null;
      let pair = "";
      let rank = -1;
      for (const [id, entry] of counts) {
        if (id === here.biomeId) continue;
        const key = coverKey(here.biomeId, id);
        if (!COVER_PAIRS.has(key) || entry.count < 3) continue;
        const next = coverPreference(key) * 100 + entry.count;
        if (next <= rank) continue;
        rank = next;
        otherId = id;
        otherCount = entry.count;
        glance = entry.dir;
        pair = key;
      }
      const same = counts.get(here.biomeId)?.count ?? 0;
      if (!glance || otherId < 0 || same < 3) continue;
      const score = coverPreference(pair) * 30 + Math.min(same, otherCount) * 2 - rough / 400;
      if (!best || score > best.score) {
        best = {
          dir,
          score,
          height: here.height,
          glance,
          biomeId: here.biomeId,
          otherBiomeId: otherId,
        };
      }
    }
  }
  if (!best) return null;
  let daytime = periodHours * 3600 * 0.3;
  let bestElev = -2;
  const period = periodHours * 3600;
  for (let stepIndex = 0; stepIndex < 24; stepIndex++) {
    const time = (stepIndex / 24) * period;
    const sun = sunDirection(tiltDegrees, periodHours, time);
    const elev = best.dir.x * sun.x + best.dir.y * sun.y + best.dir.z * sun.z;
    if (elev > bestElev) {
      bestElev = elev;
      daytime = time;
    }
  }
  return {
    ...orbitAngles(best.dir),
    distance: radius + best.height + 1_800,
    glance: tangentToward(best.dir, best.glance),
    pitch: 0.22,
    timeSeconds: daytime,
    biomeId: best.biomeId,
    otherBiomeId: best.otherBiomeId,
  };
}
