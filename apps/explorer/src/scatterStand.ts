import { effectiveSeaLevel, queryGround, scatterTreeCover } from "@planet/engine";
import type { Planet, Vec3 } from "@planet/engine";
import { spherical } from "./orbit";

export type ScatterStandKind = "grove" | "canopy" | "desert";

export interface ScatterStand {
  direction: Vec3;
  heading: Vec3;
}

function scale(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return scale(v, 1 / len);
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function tangentFrame(up: Vec3): { east: Vec3; north: Vec3 } {
  let east = { x: -up.z, y: 0, z: up.x };
  if (Math.hypot(east.x, east.y, east.z) < 0.2) east = { x: 0, y: -up.z, z: up.y };
  const radial = east.x * up.x + east.y * up.y + east.z * up.z;
  east = normalize({
    x: east.x - up.x * radial,
    y: east.y - up.y * radial,
    z: east.z - up.z * radial,
  });
  return { east, north: normalize(cross(up, east)) };
}

function headingAt(east: Vec3, north: Vec3, yaw: number): Vec3 {
  return normalize(add(scale(east, Math.cos(yaw)), scale(north, Math.sin(yaw))));
}

function offsetDirection(up: Vec3, heading: Vec3, meters: number, radius: number): Vec3 {
  return normalize(add(scale(up, radius), scale(heading, meters)));
}

function pathStaysLevel(
  planet: Planet,
  biomeId: number,
  up: Vec3,
  heading: Vec3,
  radius: number,
  hereHeight: number,
): boolean {
  const side = normalize(cross(up, heading));
  for (const meters of [12, 28]) {
    for (const lateral of [0, -16, 16]) {
      const dir = normalize(
        add(add(scale(up, radius), scale(heading, meters)), scale(side, lateral)),
      );
      const hit = queryGround(planet, dir);
      if (hit.biomeId !== biomeId || hit.waterDepth > 0.3 || hit.slope > 0.22) return false;
      if (Math.abs(hit.terrainHeight - hereHeight) > 8) return false;
    }
  }
  return true;
}

/**
 * Stand in open grass looking at a tree clump, inside a stand, or across
 * desert that stays desert. The flattest cell of a biome is often a cliff
 * rim, so the shot searches for ground that continues in the look direction.
 */
export function findScatterStand(
  planet: Planet,
  biomeId: number,
  kind: ScatterStandKind,
): ScatterStand | null {
  const radius = planet.params.radius;
  const sea = effectiveSeaLevel(planet.params);
  let best: { direction: Vec3; heading: Vec3; score: number } | null = null;
  const rows = 24;
  const cols = 48;
  for (let row = 2; row < rows - 1; row += 1) {
    const phi = (row / rows) * Math.PI;
    for (let col = 0; col < cols; col += 1) {
      const hit = queryGround(planet, spherical(1, (col / cols) * Math.PI * 2, phi));
      if (hit.biomeId !== biomeId || hit.waterDepth > 0.25 || hit.slope > 0.28) continue;
      const altitude = hit.terrainHeight - sea;
      if (altitude < 50 || altitude > 1_200) continue;
      const up = hit.direction;
      const here = scatterTreeCover(planet.params, scale(up, radius));
      if (kind === "grove" && here > 0.28) continue;
      if (kind === "canopy" && here < 0.42) continue;
      const { east, north } = tangentFrame(up);
      const yaws = kind === "desert" ? 4 : 8;
      let heading: Vec3 | null = null;
      let farCover = 0;
      if (kind === "desert") {
        let flattest = Number.POSITIVE_INFINITY;
        for (let step = 0; step < yaws; step += 1) {
          const candidate = headingAt(east, north, (step / yaws) * Math.PI * 2);
          if (!pathStaysLevel(planet, biomeId, up, candidate, radius, hit.terrainHeight)) continue;
          const far = queryGround(planet, offsetDirection(up, candidate, 70, radius));
          const slope = hit.slope + far.slope;
          if (slope < flattest) {
            flattest = slope;
            heading = candidate;
          }
        }
      } else {
        const ranked: { heading: Vec3; score: number }[] = [];
        for (let step = 0; step < yaws; step += 1) {
          const candidate = headingAt(east, north, (step / yaws) * Math.PI * 2);
          const ahead = scale(offsetDirection(up, candidate, 28, radius), radius);
          const cover = scatterTreeCover(planet.params, ahead);
          ranked.push({
            heading: candidate,
            score: kind === "grove" ? cover - here : cover,
          });
        }
        ranked.sort((a, b) => b.score - a.score);
        const lead = ranked[0];
        if (!lead) continue;
        if (kind === "grove" && lead.score < 0.55) continue;
        if (kind === "canopy" && lead.score < 0.35) continue;
        for (const option of ranked) {
          if (kind === "grove" && option.score < 0.55) break;
          if (kind === "canopy" && option.score < 0.35) break;
          if (!pathStaysLevel(planet, biomeId, up, option.heading, radius, hit.terrainHeight)) {
            continue;
          }
          heading = option.heading;
          farCover = option.score;
          break;
        }
      }
      if (!heading) continue;
      const score = kind === "desert" ? 2 - hit.slope : farCover - hit.slope;
      if (!best || score > best.score) best = { direction: up, heading, score };
    }
  }
  if (!best) return null;
  return { direction: best.direction, heading: best.heading };
}
