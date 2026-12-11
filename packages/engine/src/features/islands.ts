import { biomeIndex } from "../data/biomes";
import { MATERIAL_BASALT } from "../data/materials";
import { CLIMATE_BAKE_RESOLUTION, climateCellCount, climateCellDirection } from "../climate/grid";
import type { Vec3 } from "../noise/domainWarp";
import type { PlanetParams } from "../params";
import { normalizeSeed } from "../prng";
import { effectiveSeaLevel, reliefScale } from "../relief";
import { getGlobalBake } from "../tectonics/bake";
import {
  BoundaryKind,
  CrustKind,
  assignPlate,
  createPlateModel,
  findNeighborhood,
  hotspotInfluence,
  warpDirection,
  writeBoundary,
} from "../tectonics/plates";
import type { PlateModel } from "../tectonics/plates";
import { add, angularDistance, clamp, cross, normalize, scale, smoothstep } from "../vec3";
import type { FeatureIndex, FeatureLayer, FeatureOverride, FeatureStamp } from "./layer";
import { createSphereHash } from "./sphereHash";
import { VOLCANO_ARC_END, VOLCANO_ARC_START } from "./volcanoes";

/** Before dunes and salt. Volcano cones already ran, so a taller edifice is left alone. */
export const ISLAND_LAYER_ORDER = 400;
const STAMP_CAP = 720;
const Y_AXIS: Vec3 = { x: 0, y: 1, z: 0 };
const X_AXIS: Vec3 = { x: 1, y: 0, z: 0 };
const BEACH = biomeIndex("beach");

export const IslandKind = {
  shelf: 0,
  arc: 1,
  hotspot: 2,
} as const;

export interface CoastStamp extends FeatureStamp {
  readonly kind: number;
  /**
   * Shelf: meters below sea level of the shallow floor.
   * Island: meters of crest above sea level.
   */
  readonly relief: number;
  /** Hotspot the cluster belongs to, or -1. */
  readonly hotspotId: number;
}

interface PlateSite {
  kind: number;
  strength: number;
  distance: number;
  ownerCrust: number;
  otherCrust: number;
  ownerSubducts: boolean;
}

const EMPTY_INDEX: FeatureIndex = {
  stamps: [],
  query: () => [],
};

function hashUnit(seed: number, n: number): number {
  let x = (normalizeSeed(seed) ^ Math.imul(n + 1, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  x = (x ^ (x >>> 16)) >>> 0;
  return x / 4294967296;
}

function copyPoint(point: Vec3): Vec3 {
  return { x: point.x, y: point.y, z: point.z };
}

function geodesic(origin: Vec3, tangent: Vec3, angle: number): Vec3 {
  const radial = origin.x * tangent.x + origin.y * tangent.y + origin.z * tangent.z;
  const flat = {
    x: tangent.x - origin.x * radial,
    y: tangent.y - origin.y * radial,
    z: tangent.z - origin.z * radial,
  };
  const len = Math.hypot(flat.x, flat.y, flat.z);
  if (!(len > 1e-8) || angle === 0) return copyPoint(origin);
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle) / len;
  return normalize({
    x: origin.x * cosine + flat.x * sine,
    y: origin.y * cosine + flat.y * sine,
    z: origin.z * cosine + flat.z * sine,
  });
}

function tangentBasis(direction: Vec3): { east: Vec3; north: Vec3 } {
  const axis = Math.abs(direction.y) < 0.85 ? Y_AXIS : X_AXIS;
  const east = normalize(cross(axis, direction));
  const north = cross(direction, east);
  return { east, north };
}

/**
 * 1 on the shoulder, 0 at the rim, zero derivative at both.
 * A cosine hump on a deep basin only breaks the surface at the peak.
 */
export function islandProfile(u: number): number {
  if (!(u >= 0) || u >= 1) return 0;
  const shoulder = 0.62;
  if (u <= shoulder) return 1;
  return smoothstep(1, shoulder, u);
}

/** Flat inner shelf, then a slope out to the basin. */
export function shelfProfile(u: number): number {
  if (!(u >= 0) || u >= 1) return 0;
  const shoulder = 0.5;
  if (u <= shoulder) return 1;
  return smoothstep(1, shoulder, u);
}

function classify(model: PlateModel, point: Vec3): PlateSite | undefined {
  const warped = { x: 0, y: 0, z: 0 };
  warpDirection(model.warpSeed, point, model.warpAmount, warped);
  const neighborhood = findNeighborhood(model.plates, warped.x, warped.y, warped.z, {
    index: 0,
    other: 0,
    distance: 0,
  });
  const owner = model.plates[neighborhood.index];
  const other = model.plates[neighborhood.other];
  if (!owner || !other || owner.id === other.id) return undefined;
  const boundary = writeBoundary(owner, other, warped.x, warped.y, warped.z, {
    kind: BoundaryKind.none,
    strength: 0,
    aSubducts: false,
  });
  return {
    kind: boundary.kind,
    strength: boundary.strength,
    distance: neighborhood.distance,
    ownerCrust: owner.crust,
    otherCrust: other.crust,
    ownerSubducts: boundary.aSubducts,
  };
}

function tooClose(
  stamps: readonly CoastStamp[],
  direction: Vec3,
  minAngle: number,
  kind: number,
): boolean {
  for (const stamp of stamps) {
    if (stamp.kind !== kind) continue;
    if (angularDistance(stamp.direction, direction) < minAngle) return true;
  }
  return false;
}

function pushStamp(
  stamps: CoastStamp[],
  id: number,
  direction: Vec3,
  influence: number,
  kind: number,
  relief: number,
  hotspotId: number,
): number {
  if (stamps.length >= STAMP_CAP || !(influence > 0)) return id;
  stamps.push({
    id,
    direction: copyPoint(direction),
    influence,
    age: 0,
    kind,
    relief,
    hotspotId,
  });
  return id + 1;
}

/**
 * Islets around one shared site. The hotspot case stays inside the plume
 * kernel: the volcanic chain already steps along plate velocity.
 */
function placeCluster(
  stamps: CoastStamp[],
  id: number,
  seed: number,
  center: Vec3,
  spread: number,
  density: number,
  radius: number,
  kind: number,
  hotspotId: number,
  tag: number,
): number {
  const count = clamp(Math.round(3 + density * 0.8 + hashUnit(seed, tag) * 3), 3, 8);
  const { east, north } = tangentBasis(center);
  for (let index = 0; index < count; index++) {
    if (stamps.length >= STAMP_CAP) return id;
    const theta = (index / count) * Math.PI * 2 + hashUnit(seed, tag * 17 + index) * 0.7;
    const dist = index === 0 ? 0 : spread * (0.28 + 0.72 * hashUnit(seed, tag * 31 + index));
    const tangent = add(scale(east, Math.cos(theta)), scale(north, Math.sin(theta)));
    const direction = index === 0 ? center : geodesic(center, tangent, dist);
    const size =
      (kind === IslandKind.hotspot ? 2_400 : 5_500) +
      hashUnit(seed, tag * 13 + index + 3) * (kind === IslandKind.hotspot ? 4_200 : 9_000);
    const influence = Math.min(size / radius, 0.45);
    const crest =
      50 + hashUnit(seed, tag * 19 + index + 8) * (kind === IslandKind.hotspot ? 280 : 520);
    if (tooClose(stamps, direction, influence * 0.65, kind)) continue;
    id = pushStamp(stamps, id, direction, influence, kind, crest, hotspotId);
  }
  return id;
}

function generateCoasts(params: PlanetParams): FeatureIndex {
  const wantShelf = params.shelfWidth > 0;
  const wantIslands = params.archipelagoDensity > 0;
  if ((!wantShelf && !wantIslands) || !(params.radius > 0)) return EMPTY_INDEX;
  const model = createPlateModel(params);
  if (model.plates.length === 0) return EMPTY_INDEX;
  const bake = getGlobalBake(params);
  const seed = normalizeSeed(params.seed);
  const radius = params.radius;
  const stamps: CoastStamp[] = [];
  let id = 0;

  const shelfInfluence = wantShelf ? Math.min(params.shelfWidth / radius, 1.15) : 0;
  const shelfSpacing = shelfInfluence * 0.38;

  const density = Math.max(params.archipelagoDensity, 0);
  const arcSpacing = wantIslands ? 28_000 / (radius * Math.max(density, 0.2)) : Math.PI;

  const count = climateCellCount(CLIMATE_BAKE_RESOLUTION);
  for (let cell = 0; cell < count; cell++) {
    if (stamps.length >= STAMP_CAP) break;
    const direction = climateCellDirection(cell, CLIMATE_BAKE_RESOLUTION);
    const tectonic = bake.sample(direction);
    if (
      tectonic.crust !== CrustKind.oceanic ||
      tectonic.height * reliefScale(radius) >= effectiveSeaLevel(params)
    )
      continue;

    if (
      wantShelf &&
      tectonic.boundaryDistance < 0.09 &&
      !tooClose(stamps, direction, shelfSpacing, IslandKind.shelf)
    ) {
      const trench =
        tectonic.boundary === BoundaryKind.subduction &&
        tectonic.boundaryDistance < 0.16 &&
        tectonic.uplift < -40;
      if (!trench) {
        const site = classify(model, direction);
        if (
          site &&
          site.ownerCrust === CrustKind.oceanic &&
          site.otherCrust === CrustKind.continental &&
          site.distance < 0.09
        ) {
          const depth = 45 + hashUnit(seed, cell + 11) * 100;
          id = pushStamp(stamps, id, direction, shelfInfluence, IslandKind.shelf, depth, -1);
        }
      }
    }

    if (!wantIslands || tectonic.boundary !== BoundaryKind.subduction) continue;
    if (
      tectonic.boundaryDistance < VOLCANO_ARC_START ||
      tectonic.boundaryDistance > VOLCANO_ARC_END
    ) {
      continue;
    }
    if (hotspotInfluence(model.hotspots, direction.x, direction.y, direction.z) > 0.35) continue;
    if (tooClose(stamps, direction, arcSpacing, IslandKind.arc)) continue;
    const site = classify(model, direction);
    if (!site || site.kind !== BoundaryKind.subduction || site.ownerSubducts) continue;
    if (site.ownerCrust !== CrustKind.oceanic || !(site.strength > 0.15)) continue;
    if (site.distance < VOLCANO_ARC_START || site.distance > VOLCANO_ARC_END) continue;
    const spread = (2_200 + hashUnit(seed, cell) * 2_800) / radius;
    id = placeCluster(
      stamps,
      id,
      seed,
      direction,
      spread,
      density,
      radius,
      IslandKind.arc,
      -1,
      cell + 1000,
    );
  }

  if (wantIslands) {
    for (const hotspot of model.hotspots) {
      if (stamps.length >= STAMP_CAP) break;
      const plate = assignPlate(model.plates, hotspot.site, model.warpSeed, model.warpAmount);
      const tectonic = bake.sample(hotspot.site);
      if (
        plate.crust !== CrustKind.oceanic ||
        tectonic.height * reliefScale(radius) >= effectiveSeaLevel(params)
      )
        continue;
      if (tooClose(stamps, hotspot.site, hotspot.radius * 0.8, IslandKind.hotspot)) continue;
      id = placeCluster(
        stamps,
        id,
        seed,
        hotspot.site,
        hotspot.radius * 0.62,
        density,
        radius,
        IslandKind.hotspot,
        hotspot.id,
        8_000 + hotspot.id,
      );
    }
  }

  if (stamps.length === 0) return EMPTY_INDEX;
  return createSphereHash(stamps);
}

function asCoast(stamp: FeatureStamp): CoastStamp {
  return stamp as CoastStamp;
}

function trenchFade(params: PlanetParams, direction: Vec3): number {
  const tectonic = getGlobalBake(params).sample(direction);
  if (tectonic.boundary !== BoundaryKind.subduction || !(tectonic.uplift < -20)) return 0;
  const along = 1 - smoothstep(0.04, 0.2, tectonic.boundaryDistance);
  const deep = smoothstep(-20, -140, tectonic.uplift);
  return along * deep;
}

/** Positive meters added by shelves and islands. The larger lift wins, so overlaps do not stack. */
export function coastLift(
  params: PlanetParams,
  direction: Vec3,
  height: number,
  nearby: readonly FeatureStamp[],
): number {
  let shelfLift = 0;
  let islandLift = 0;
  for (const stamp of nearby) {
    const coast = asCoast(stamp);
    if (!(coast.influence > 0)) continue;
    const u = angularDistance(direction, coast.direction) / coast.influence;
    if (coast.kind === IslandKind.shelf) {
      const weight = shelfProfile(u);
      if (!(weight > 0)) continue;
      const target = effectiveSeaLevel(params) - coast.relief * reliefScale(params.radius);
      const lift = Math.max(0, target - height) * weight;
      if (lift > shelfLift) shelfLift = lift;
      continue;
    }
    if (height >= effectiveSeaLevel(params)) continue;
    const weight = islandProfile(u);
    if (!(weight > 0)) continue;
    const peak = effectiveSeaLevel(params) + coast.relief * reliefScale(params.radius);
    const lift = Math.max(0, peak - height) * weight;
    if (lift > islandLift) islandLift = lift;
  }
  if (shelfLift > 0) shelfLift *= 1 - trenchFade(params, direction);
  return Math.max(shelfLift, islandLift);
}

function islandCover(direction: Vec3, nearby: readonly FeatureStamp[]): number {
  let cover = 0;
  for (const stamp of nearby) {
    const coast = asCoast(stamp);
    if (coast.kind === IslandKind.shelf || !(coast.influence > 0)) continue;
    const u = angularDistance(direction, coast.direction) / coast.influence;
    cover = Math.max(cover, islandProfile(u));
  }
  return cover;
}

export const islandLayer: FeatureLayer = {
  id: "islands",
  order: ISLAND_LAYER_ORDER,
  generate: generateCoasts,
  applyHeight(direction, height, context, nearby) {
    if (nearby.length === 0) return height;
    const { shelfWidth, archipelagoDensity } = context.params;
    if (!(shelfWidth > 0) && !(archipelagoDensity > 0)) return height;
    return height + coastLift(context.params, direction, height, nearby);
  },
  applySurface(direction, context, nearby): FeatureOverride | undefined {
    if (!(context.params.archipelagoDensity > 0) || nearby.length === 0) return undefined;
    if (context.biomeId === BEACH) return undefined;
    if (islandCover(direction, nearby) < 0.45) return undefined;
    return { materialId: MATERIAL_BASALT };
  },
};
