import { sampleClimate } from "./climate/bake";
import { applyFeatureHeight, applyFeatureSurface } from "./features/compose";
import type { SampleDetail } from "./features/compose";
import { iceMaterial, sampleGlacier, sampleHydrology } from "./hydrology/bake";
import type { HydrologySample } from "./hydrology/bake";
import type { Vec3 } from "./noise/domainWarp";
import type { PlanetParams } from "./params";
import { effectiveSeaLevel, reliefScale } from "./relief";
import { terrainHeight } from "./terrain";
import type { GlobalBake } from "./tectonics/bake";
import { getGlobalBake } from "./tectonics/bake";
import { add, clamp, cross, dot, normalize, scale, sub } from "./vec3";

export interface PlanetSample {
  /** Radial displacement from the planet radius, in meters. Tectonic shelf plus layered detail. */
  height: number;
  /** `height - seaLevel`, in meters. Negative is below sea level. */
  seaRelativeHeight: number;
  /** Owning plate. The cells partition the sphere. */
  plateId: number;
  /** `CrustKind.oceanic` or `CrustKind.continental`. */
  crust: number;
  /** `BoundaryKind` of the nearest boundary. */
  boundary: number;
  /** Radians to that boundary. */
  boundaryDistance: number;
  /** Boundary relief in meters, before the crust shelf and detail noise. */
  uplift: number;
  /** Hotspot kernel in [0, 1]. */
  hotspot: number;
  /** Mean annual surface temperature, °C. */
  temperature: number;
  /** 0 dry, 1 saturated. */
  moisture: number;
  /** Moisture dropped on the coarse cell, in the same 0–1 units. */
  rainfall: number;
  windX: number;
  windY: number;
  windZ: number;
  /** Meters to the nearest ocean cell on the climate bake. */
  oceanDistance: number;
  /** 0 on the coast, approaching 1 deep inland. */
  continentality: number;
  biomeId: number;
  secondaryBiomeId: number;
  /** Weight of {@link biomeId}. The remainder is the secondary biome. */
  biomeWeight: number;
  materialId: number;
  /**
   * Strongest feature coverage in [0, 1]. Craters use it as bowl coverage.
   * Volcanoes use the low half for extinct cones and the high half for
   * erupting cones and lava. Canyons use it as cut depth over that
   * segment's depth, so a floor is brighter than its rim. Dunes write
   * coverage into the low half and salt flats write theirs into the high
   * half, so those two debug views can share this one value.
   */
  featureMask: number;
  /** Meters carved out of the macro height before detail noise. */
  carve: number;
  /** 0 off a channel, 1 on the thalweg. */
  riverMask: number;
  /** Channel width, meters. */
  riverWidth: number;
  /** Unit tangent of the drainage direction. Zero in the ocean. */
  flowX: number;
  flowY: number;
  flowZ: number;
  /** Rainfall-weighted upstream area, square meters. */
  accumulation: number;
  /** 1 inside a lake large enough to draw. */
  lakeMask: number;
  /** Absolute lake surface, meters. 0 outside a drawn lake. */
  lakeLevel: number;
  /** 0 no ice, 1 a glacier. */
  glacier: number;
  /** 1 where a river widens into the sea. */
  delta: number;
  /** Absolute inland water surface. NaN on dry land. */
  waterLevel: number;
}

export interface SurfaceFrame {
  direction: Vec3;
  /** Planet-centered position divided by radius, so the undisturbed body is the unit sphere. */
  position: Vec3;
  normal: Vec3;
  /** Angle between the normal and the radial direction, in radians. */
  slope: number;
  sample: PlanetSample;
}

/**
 * Sampler surface used by the single-resolution mesh.
 * `createPlanet` lives in `planet.ts` so chunk generation can call
 * `sampleDirection` without a cycle through the chunk builder.
 */
export interface Planet {
  readonly params: PlanetParams;
  sample(dir: Vec3): PlanetSample;
}

/**
 * Finite-difference step in radians on the unit sphere.
 * Small enough to follow the displacement, large enough that float64
 * subtraction still sees the slope.
 */
const NORMAL_EPSILON = 1e-4;

const Y_AXIS: Vec3 = { x: 0, y: 1, z: 0 };
const X_AXIS: Vec3 = { x: 1, y: 0, z: 0 };

function fieldsFor(params: PlanetParams, bake?: GlobalBake): GlobalBake {
  return bake ?? getGlobalBake(params);
}

/**
 * Tectonic shelf, minus the baked river valley, then layered detail, then
 * feature stamps. Detail stays on top of the carve so a slider for hills
 * does not rebake the rivers. The thalweg keeps less of that detail so the
 * channel is not erased. Stamps run in `FEATURE_LAYERS` order.
 */
function carvedBase(
  params: PlanetParams,
  unitDir: Vec3,
  bake: GlobalBake | undefined,
  hydro: HydrologySample,
): number {
  const scale = reliefScale(params.radius);
  const tectonic = fieldsFor(params, bake).sample(unitDir);
  const detail = terrainHeight(params, unitDir) * (1 - 0.45 * hydro.riverMask);
  // The plate bake is reference meters so a radius drag does not rebake it.
  return tectonic.height * scale - hydro.carve + detail;
}

function heightAt(
  params: PlanetParams,
  unitDir: Vec3,
  bake?: GlobalBake,
  detail?: SampleDetail,
): number {
  const hydro = sampleHydrology(params, unitDir);
  return applyFeatureHeight(params, unitDir, carvedBase(params, unitDir, bake, hydro), detail)
    .height;
}

function assertRadius(radius: number): void {
  if (!Number.isFinite(radius) || radius <= 0) {
    throw new Error("radius must be a finite number > 0");
  }
}

export function sampleDirection(
  params: PlanetParams,
  dir: Vec3,
  bake?: GlobalBake,
  detail?: SampleDetail,
): PlanetSample {
  const direction = normalize(dir);
  const fields = fieldsFor(params, bake);
  const tectonic = fields.sample(direction);
  const hydro = sampleHydrology(params, direction);
  const featured = applyFeatureHeight(
    params,
    direction,
    carvedBase(params, direction, fields, hydro),
    detail,
  );
  const seaRelativeHeight = featured.height - effectiveSeaLevel(params);
  const climate = sampleClimate(params, direction, seaRelativeHeight);
  const glacier = sampleGlacier(params, direction, seaRelativeHeight, climate.moisture);
  const surface = applyFeatureSurface(
    params,
    direction,
    {
      biomeId: climate.biomeId,
      secondaryBiomeId: climate.secondaryBiomeId,
      biomeWeight: climate.biomeWeight,
      materialId: climate.materialId,
    },
    detail,
  );
  return {
    height: featured.height,
    seaRelativeHeight,
    plateId: tectonic.plateId,
    crust: tectonic.crust,
    boundary: tectonic.boundary,
    boundaryDistance: tectonic.boundaryDistance,
    uplift: tectonic.uplift,
    hotspot: tectonic.hotspot,
    ...climate,
    ...surface,
    materialId: iceMaterial(surface.materialId, glacier, seaRelativeHeight),
    featureMask: featured.featureMask,
    carve: hydro.carve,
    riverMask: hydro.riverMask,
    riverWidth: hydro.riverWidth,
    flowX: hydro.flowX,
    flowY: hydro.flowY,
    flowZ: hydro.flowZ,
    accumulation: hydro.accumulation,
    lakeMask: hydro.lakeMask,
    lakeLevel: hydro.lakeLevel,
    glacier,
    delta: hydro.delta,
    waterLevel: renderedWaterLevel(hydro, featured.height, effectiveSeaLevel(params)),
  };
}

/**
 * Standing water on a cell the hydrology pass already accepted as a basin
 * floor. The layer is shallow and follows that ground. Peaks and slopes are
 * not in the mask, so they stay dry. The tectonic spill is not the drawn
 * surface: detail noise would leave it floating or draped on a mountainside.
 */
const LAKE_SKIN_M = 4;

function renderedWaterLevel(
  hydro: HydrologySample,
  renderedHeight: number,
  seaLevel: number,
): number {
  if (hydro.lakeMask > 0 && hydro.lakeLevel > seaLevel + 1 && renderedHeight > seaLevel) {
    const surface = renderedHeight + LAKE_SKIN_M;
    if (surface > seaLevel + 1) return surface;
    return Number.NaN;
  }
  if (!(hydro.clearance > 0) || !(hydro.waterLevel > seaLevel + 1)) return Number.NaN;
  const surface = renderedHeight + hydro.clearance;
  if (surface > seaLevel + 1) return surface;
  return Number.NaN;
}

function displaced(
  params: PlanetParams,
  dir: Vec3,
  bake?: GlobalBake,
  detail?: SampleDetail,
): Vec3 {
  const direction = normalize(dir);
  const height = heightAt(params, direction, bake, detail);
  return scale(direction, 1 + height / params.radius);
}

function tangentFrame(direction: Vec3): { tangent: Vec3; bitangent: Vec3 } {
  // A radial vector parallel to the reference axis would make the cross product vanish.
  const reference = Math.abs(direction.y) < 0.9 ? Y_AXIS : X_AXIS;
  const tangent = normalize(cross(reference, direction));
  const bitangent = normalize(cross(direction, tangent));
  return { tangent, bitangent };
}

/**
 * Normal from central differences on the displaced sphere, not from the mesh.
 * Edge vertices on adjacent cube faces share a direction, so they share this normal.
 */
export function surfaceFrame(params: PlanetParams, dir: Vec3, bake?: GlobalBake): SurfaceFrame {
  assertRadius(params.radius);
  const direction = normalize(dir);
  const fields = fieldsFor(params, bake);
  const sampled = sampleDirection(params, direction, fields);
  const position = scale(direction, 1 + sampled.height / params.radius);
  const { tangent, bitangent } = tangentFrame(direction);
  const aheadT = displaced(params, add(direction, scale(tangent, NORMAL_EPSILON)), fields);
  const aheadB = displaced(params, add(direction, scale(bitangent, NORMAL_EPSILON)), fields);
  const normal = normalize(cross(sub(aheadT, position), sub(aheadB, position)));
  const slope = Math.acos(clamp(dot(normal, direction), -1, 1));
  const climate = sampleClimate(params, direction, sampled.seaRelativeHeight, slope);
  const glacier = sampleGlacier(params, direction, sampled.seaRelativeHeight, climate.moisture);
  const surface = applyFeatureSurface(params, direction, {
    biomeId: climate.biomeId,
    secondaryBiomeId: climate.secondaryBiomeId,
    biomeWeight: climate.biomeWeight,
    materialId: climate.materialId,
  });
  const sample = {
    ...sampled,
    ...climate,
    ...surface,
    materialId: iceMaterial(surface.materialId, glacier, sampled.seaRelativeHeight),
    featureMask: sampled.featureMask,
    glacier,
  };
  return { direction, position, normal, slope, sample };
}
