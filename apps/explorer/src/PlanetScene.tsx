import {
  BIOME_COUNT,
  MATERIAL_COUNT,
  biomeDebugId,
  biomePaletteRgba,
  createPlanet,
  effectiveSeaLevel,
  magneticPole,
  materialPaletteRgba,
  queryGround,
  landBody,
  sampleWeather,
  scatterQualityProfile,
  selectChunkPlan,
  terrainRelief,
  weatherCloudField,
} from "@planet/engine";
import type { Planet, Vec3 } from "@planet/engine";
import {
  createChunkMeshManager,
  createPlanetVisuals,
  createScatterLayer,
  sunDirection,
} from "@planet/renderer";
import type { ChunkMeshManager, PlanetVisuals } from "@planet/renderer";
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { FogExp2, Group, PerspectiveCamera } from "three";
import { ensureGlobalBake } from "./bakeClient";
import { createPlanetChunkSource } from "./chunkSource";
import { formatChunkStats } from "./chunkStats";
import {
  createExploreState,
  formatClock,
  formatExploreHud,
  formatWeather,
  localSolarHours,
  spinAxis,
  stepExplore,
} from "./explore";
import type { ControlInput, ExploreFrame, OrbitView } from "./explore";
import { applyOrbitDrag, spherical } from "./orbit";
import { findScatterStand } from "./scatterStand";
import type { ScatterStandKind } from "./scatterStand";
import { findBiomePairPose, findFieldPose, findShorePose, findSunsetPose } from "./shots";
import { usePlanetStore } from "./store";
import { terrainCacheKey } from "./terrainKey";

const MESH_REBUILD_DELAY_MS = 80;

/** Particles and ground tint fade out above the surface. Matches the weather layer. */
function groundWeatherFade(altitude: number): number {
  if (altitude <= 80) return 1;
  if (altitude >= 2_880) return 0;
  const t = (altitude - 80) / 2_800;
  return 1 - t * t * (3 - 2 * t);
}
const LOOK_SPEED = 0.0022;
const ORBIT_RADIUS_SCALE = 3.2;

interface PlanetCameraApi {
  setView: (view: Partial<OrbitView>) => void;
  getView: () => OrbitView;
}

export function PlanetScene({
  statsRef,
  hudRef,
}: {
  statsRef: RefObject<HTMLPreElement | null>;
  hudRef: RefObject<HTMLPreElement | null>;
}) {
  const params = usePlanetStore((state) => state.params);
  const debugChannel = usePlanetStore((state) => state.debugChannel);
  const scatterQuality = usePlanetStore((state) => state.scatterQuality);
  const timeScale = usePlanetStore((state) => state.timeScale);
  const [displayParams, setDisplayParams] = useState(params);
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const root = useMemo(() => new Group(), []);
  const fog = useMemo(() => new FogExp2(0x9aa7b0, 0), []);
  const explore = useRef(createExploreState());
  const frameRef = useRef<ExploreFrame | null>(null);
  const keysRef = useRef(new Set<string>());
  const pointerRef = useRef({ x: 0, y: 0 });
  const edgeRef = useRef({ fly: false, land: false, jump: false });
  const timeRef = useRef(0);
  const windTimeRef = useRef(0);
  const scriptedRef = useRef({ forward: 0, sprint: false });
  const timeScaleRef = useRef(timeScale);
  timeScaleRef.current = timeScale;
  const qualityRef = useRef(scatterQuality);
  qualityRef.current = scatterQuality;
  const planetRef = useRef<Planet | null>(null);
  const channelRef = useRef(debugChannel);
  const managerRef = useRef<ChunkMeshManager | null>(null);
  const visualsRef = useRef<PlanetVisuals | null>(null);
  const scatterRef = useRef<ReturnType<typeof createScatterLayer> | null>(null);

  useEffect(() => {
    if (displayParams === params) return;
    const handle = window.setTimeout(() => setDisplayParams(params), MESH_REBUILD_DELAY_MS);
    return () => window.clearTimeout(handle);
  }, [params, displayParams]);

  channelRef.current = debugChannel;

  useEffect(() => {
    let cancelled = false;
    const next = displayParams;
    void ensureGlobalBake(next).then(() => {
      if (cancelled) return;
      planetRef.current = createPlanet(next);
    });
    return () => {
      cancelled = true;
    };
  }, [displayParams]);

  const source = useMemo(
    () =>
      createPlanetChunkSource(
        () => {
          const planet = planetRef.current;
          if (!planet) throw new Error("planet is not baked yet");
          return planet;
        },
        () => channelRef.current,
      ),
    [],
  );

  useEffect(() => {
    const visuals = createPlanetVisuals(root);
    visualsRef.current = visuals;
    const scatter = createScatterLayer(root, gl);
    scatterRef.current = scatter;
    const manager = createChunkMeshManager(root, source, {
      attachments: [visuals.waterAttachment],
      biomePalette: biomePaletteRgba(),
      materialPalette: materialPaletteRgba(),
      biomeCount: BIOME_COUNT,
      materialCount: MATERIAL_COUNT,
      onResident: scatter,
    });
    managerRef.current = manager;
    return () => {
      manager.dispose();
      scatter.dispose();
      visuals.dispose();
      if (managerRef.current === manager) managerRef.current = null;
      if (visualsRef.current === visuals) visualsRef.current = null;
      if (scatterRef.current === scatter) scatterRef.current = null;
    };
  }, [root, source, gl]);

  useEffect(() => {
    return () => source.dispose();
  }, [source]);

  useEffect(() => {
    const element = gl.domElement;
    const orbit = explore.current.orbit;
    let dragging = false;
    let pointerX = 0;
    let pointerY = 0;

    const typing = (event: Event) => {
      const target = event.target;
      return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      dragging = true;
      pointerX = event.clientX;
      pointerY = event.clientY;
      element.setPointerCapture(event.pointerId);
      if (explore.current.mode !== "orbit") {
        const lock = element.requestPointerLock();
        void Promise.resolve(lock).catch(() => undefined);
      }
    };
    const onPointerUp = (event: PointerEvent) => {
      dragging = false;
      if (element.hasPointerCapture(event.pointerId))
        element.releasePointerCapture(event.pointerId);
    };
    const onPointerMove = (event: PointerEvent) => {
      const locked = document.pointerLockElement === element;
      if (explore.current.mode !== "orbit" && (locked || dragging)) {
        pointerRef.current.x += locked ? event.movementX : event.clientX - pointerX;
        pointerRef.current.y += locked ? event.movementY : event.clientY - pointerY;
      } else if (dragging) {
        applyOrbitDrag(orbit, event.clientX - pointerX, event.clientY - pointerY);
        orbit.glance = null;
        orbit.pitchOverride = null;
      }
      pointerX = event.clientX;
      pointerY = event.clientY;
    };
    const onWheel = (event: WheelEvent) => {
      if (explore.current.mode !== "orbit") return;
      event.preventDefault();
      orbit.distance *= Math.exp(event.deltaY * 0.0012);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (typing(event)) return;
      keysRef.current.add(event.code);
      if (event.repeat) return;
      if (event.code === "KeyF") edgeRef.current.fly = true;
      else if (event.code === "KeyG") edgeRef.current.land = true;
      else if (event.code === "Space") edgeRef.current.jump = true;
      if (explore.current.mode === "orbit") {
        if (event.key === "=" || event.key === "+" || event.key === "]") orbit.distance *= 0.85;
        else if (event.key === "-" || event.key === "_" || event.key === "[")
          orbit.distance *= 1.18;
      } else if (event.code === "Space") {
        event.preventDefault();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      keysRef.current.delete(event.code);
    };
    const onBlur = () => {
      keysRef.current.clear();
    };

    element.addEventListener("pointerdown", onPointerDown);
    element.addEventListener("pointerup", onPointerUp);
    element.addEventListener("pointercancel", onPointerUp);
    element.addEventListener("pointermove", onPointerMove);
    element.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("pointerup", onPointerUp);
      element.removeEventListener("pointercancel", onPointerUp);
      element.removeEventListener("pointermove", onPointerMove);
      element.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [gl, pointerRef]);

  useEffect(() => {
    const api: PlanetCameraApi = {
      setView(view) {
        if (view.theta !== undefined) explore.current.orbit.theta = view.theta;
        if (view.phi !== undefined) explore.current.orbit.phi = view.phi;
        if (view.distance !== undefined) explore.current.orbit.distance = view.distance;
        if ("glance" in view) explore.current.orbit.glance = view.glance ?? null;
        if ("pitchOverride" in view)
          explore.current.orbit.pitchOverride = view.pitchOverride ?? null;
        explore.current.mode = "orbit";
      },
      getView: () => ({ ...explore.current.orbit }),
    };
    const applyPose = (pose: {
      theta: number;
      phi: number;
      distance: number;
      glance: Vec3;
      pitch: number;
      timeSeconds: number;
    }) => {
      usePlanetStore.getState().setTimeScale(0);
      timeRef.current = pose.timeSeconds;
      explore.current.orbit.theta = pose.theta;
      explore.current.orbit.phi = pose.phi;
      explore.current.orbit.distance = pose.distance;
      explore.current.orbit.glance = pose.glance;
      explore.current.orbit.pitchOverride = pose.pitch;
      explore.current.mode = "orbit";
    };
    const shot = {
      setTime: (seconds: number) => {
        timeRef.current = seconds;
      },
      setTimeScale: (scale: number) => {
        usePlanetStore.getState().setTimeScale(scale);
      },
      frameBiomePair: () => {
        const active = planetRef.current;
        if (!active) return null;
        const pose = findBiomePairPose(
          (dir) => {
            const hit = active.sample(dir);
            return {
              height: hit.height,
              seaRelativeHeight: hit.seaRelativeHeight,
              biomeId: hit.biomeId,
            };
          },
          active.params.radius,
          active.params.axialTilt,
          active.params.rotationPeriod,
        );
        if (!pose) return null;
        applyPose(pose);
        return { biomeId: pose.biomeId, otherBiomeId: pose.otherBiomeId };
      },
      frameOrbit: () => {
        usePlanetStore.getState().setTimeScale(0);
        const active = planetRef.current?.params;
        if (!active) return;
        const facing = spherical(1, 0.75, 0.95);
        let bestTime = 0;
        let bestScore = Number.POSITIVE_INFINITY;
        const period = active.rotationPeriod * 3600;
        for (let step = 0; step < 72; step++) {
          const time = (step / 72) * period;
          const sun = sunDirection(active.axialTilt, active.rotationPeriod, time);
          const elev = facing.x * sun.x + facing.y * sun.y + facing.z * sun.z;
          const score = Math.abs(elev - 0.22);
          if (score < bestScore) {
            bestScore = score;
            bestTime = time;
          }
        }
        timeRef.current = bestTime;
        explore.current.orbit.theta = 0.75;
        explore.current.orbit.phi = 0.95;
        explore.current.orbit.distance = active.radius * ORBIT_RADIUS_SCALE;
        explore.current.orbit.glance = null;
        explore.current.orbit.pitchOverride = 0;
        explore.current.mode = "orbit";
      },
      frameSunset: () => {
        const active = planetRef.current;
        if (!active) return;
        applyPose(
          findSunsetPose(
            (dir) => active.sample(dir),
            active.params.radius,
            active.params.axialTilt,
            active.params.rotationPeriod,
          ),
        );
      },
      frameShore: () => {
        const active = planetRef.current;
        if (!active) return;
        applyPose(
          findShorePose(
            (dir) => active.sample(dir),
            active.params.radius,
            timeRef.current,
            active.params.axialTilt,
            active.params.rotationPeriod,
          ),
        );
      },
      frameRiver: () => {
        const active = planetRef.current;
        if (!active) return;
        applyPose(
          findFieldPose(
            (dir) => {
              const hit = active.sample(dir);
              const land = hit.seaRelativeHeight > 20 && hit.lakeMask < 0.5 ? 1 : 0;
              const width = hit.riverWidth;
              const mask = hit.riverMask;
              const shaped =
                mask > 0.2 && width > 40
                  ? mask * (0.35 + Math.exp(-(Math.log(width / 250) ** 2 / 2)))
                  : 0;
              return {
                height: hit.height,
                score: land * shaped,
                glance: { x: hit.flowX, y: hit.flowY, z: hit.flowZ },
              };
            },
            active.params.radius,
            650,
            active.params.axialTilt,
            active.params.rotationPeriod,
            0.18,
            48,
            96,
          ),
        );
      },
      frameLake: () => {
        const active = planetRef.current;
        if (!active) return;
        applyPose(
          findFieldPose(
            (dir) => {
              const hit = active.sample(dir);
              const inland = hit.seaRelativeHeight > 40 && hit.seaRelativeHeight < 2_200 ? 1 : 0;
              return {
                height: hit.height,
                score: inland * hit.lakeMask,
                glance: { x: hit.flowX, y: 0, z: hit.flowZ },
              };
            },
            active.params.radius,
            1_600,
            active.params.axialTilt,
            active.params.rotationPeriod,
            0.5,
          ),
        );
      },
      frameGlacier: () => {
        const active = planetRef.current;
        if (!active) return;
        applyPose(
          findFieldPose(
            (dir) => {
              const hit = active.sample(dir);
              return {
                height: hit.height,
                score: hit.glacier > 0.55 ? hit.glacier * hit.seaRelativeHeight : 0,
                glance: { x: dir.z, y: 0, z: -dir.x },
              };
            },
            active.params.radius,
            800,
            active.params.axialTilt,
            active.params.rotationPeriod,
            0.4,
          ),
        );
      },
      frameWeather: (kind: "rain" | "snow" | "dust" | "fog") => {
        const active = planetRef.current;
        if (!active) return;
        // Lock the clock the search used, so a daylight pose does not advect the storm away.
        usePlanetStore.getState().setParam("weatherFrozen", 1);
        applyPose(
          findFieldPose(
            (dir) => {
              const hit = active.sample(dir);
              const weather = sampleWeather(active.params, dir, 0);
              const rain = weather?.rain ?? 0;
              const snow = weather?.snow ?? 0;
              const dust = weather?.dust ?? 0;
              const fogAmount = weather?.fog ?? 0;
              const ground = hit.seaRelativeHeight;
              // A view from 40 m covers the ground for a hundred meters. A narrow shelf reads as sky.
              const reach = kind === "fog" ? 1_200 : 400;
              const step = reach / active.params.radius;
              let rough = 0;
              for (const offset of [
                [step, 0, 0],
                [-step, 0, 0],
                [0, 0, step],
                [0, 0, -step],
              ] as const) {
                const neighbor = active.sample({
                  x: dir.x + offset[0],
                  y: dir.y + offset[1],
                  z: dir.z + offset[2],
                });
                rough = Math.max(rough, Math.abs(neighbor.height - hit.height) / reach);
              }
              const flat = 1 / (1 + rough * rough * 12);
              const value =
                kind === "rain"
                  ? (ground > 8 && ground < 2_500 ? 1 : 0) * rain
                  : kind === "snow"
                    ? (ground > -20 ? 1 : 0) * snow
                    : kind === "dust"
                      ? (ground > 40 ? 1 : 0) * dust * (1 - rain)
                      : (ground > 2 ? 1 : 0) * fogAmount * (1 - rain * 0.65);
              return {
                height: hit.height,
                score: flat * value,
                glance: { x: dir.z, y: 0, z: -dir.x },
              };
            },
            active.params.radius,
            kind === "fog" ? 900 : 550,
            active.params.axialTilt,
            active.params.rotationPeriod,
            kind === "fog" ? 0.62 : 0.4,
            22,
            44,
          ),
        );
      },
      hideClouds: () => {
        const store = usePlanetStore.getState();
        store.setTimeScale(0);
        store.setParam("cloudDensity", 0);
        store.setParam("cloudCoverage", 0);
      },
      bakeSample: (x: number, y: number, z: number) => {
        const planet = planetRef.current;
        if (!planet) return null;
        const hit = planet.bake.sample({ x, y, z });
        return {
          uplift: hit.uplift,
          height: hit.height,
          boundary: hit.boundary,
          boundaryDistance: hit.boundaryDistance,
        };
      },
      planetRadius: () => planetRef.current?.params.radius ?? 0,
      frameAt: (
        x: number,
        y: number,
        z: number,
        distance: number,
        pitch: number,
        glance: { x: number; y: number; z: number } | null,
      ) => {
        const active = planetRef.current?.params;
        if (!active) return;
        const len = Math.hypot(x, y, z) || 1;
        const facing = { x: x / len, y: y / len, z: z / len };
        usePlanetStore.getState().setTimeScale(0);
        let bestTime = 0;
        let bestScore = Number.POSITIVE_INFINITY;
        const period = active.rotationPeriod * 3600;
        for (let step = 0; step < 72; step++) {
          const time = (step / 72) * period;
          const sun = sunDirection(active.axialTilt, active.rotationPeriod, time);
          const elev = facing.x * sun.x + facing.y * sun.y + facing.z * sun.z;
          const score = Math.abs(elev - 0.34);
          if (score < bestScore) {
            bestScore = score;
            bestTime = time;
          }
        }
        timeRef.current = bestTime;
        const phi = Math.acos(Math.min(1, Math.max(-1, facing.y)));
        explore.current.orbit.theta = Math.atan2(facing.z, facing.x);
        explore.current.orbit.phi = Math.min(Math.PI - 0.05, Math.max(0.05, phi));
        explore.current.orbit.distance = distance;
        explore.current.orbit.glance = glance;
        explore.current.orbit.pitchOverride = pitch;
        explore.current.mode = "orbit";
      },
      clearWeather: () => {
        const store = usePlanetStore.getState();
        store.setTimeScale(0);
        store.setParam("weatherIntensity", 0);
        store.setParam("weatherFrozen", 1);
      },
      frameAirless: () => {
        const store = usePlanetStore.getState();
        store.setTimeScale(0);
        store.setParam("atmosphereDensity", 0);
        store.setParam("cloudDensity", 0);
        store.setParam("cloudCoverage", 0);
        const radius = usePlanetStore.getState().params.radius;
        explore.current.orbit.distance = radius * ORBIT_RADIUS_SCALE;
        explore.current.orbit.glance = null;
        explore.current.orbit.pitchOverride = 0;
        explore.current.mode = "orbit";
      },
    };
    const exploreApi = {
      snapshot: () => frameRef.current,
      dropOnSlope: (minSlope: number, maxSlope: number) => {
        const planet = planetRef.current;
        if (!planet) return null;
        let best: { direction: Vec3; slope: number } | null = null;
        for (let band = 1; band < 9; band++) {
          const phi = (band / 9) * Math.PI;
          for (let step = 0; step < 16; step++) {
            const theta = (step / 16) * Math.PI * 2;
            const hit = queryGround(planet, spherical(1, theta, phi));
            if (hit.waterDepth > 0.4) continue;
            if (hit.slope < minSlope || hit.slope > maxSlope) continue;
            if (!best || hit.slope > best.slope) {
              best = { direction: hit.direction, slope: hit.slope };
            }
          }
        }
        if (!best) return null;
        const ground = queryGround(planet, best.direction);
        const distance = ground.terrainRadius + 4;
        explore.current.body = landBody(
          {
            x: best.direction.x * distance,
            y: best.direction.y * distance,
            z: best.direction.z * distance,
          },
          { x: -best.direction.z, y: 0, z: best.direction.x },
          ground,
        );
        explore.current.mode = "walk";
        return best.slope;
      },
      aimHorizon: () => {
        const pose =
          explore.current.mode === "fly"
            ? explore.current.fly
            : explore.current.mode === "walk"
              ? explore.current.body
              : null;
        if (!pose) return;
        const len = Math.hypot(pose.position.x, pose.position.y, pose.position.z);
        if (len < 1) return;
        const up = {
          x: pose.position.x / len,
          y: pose.position.y / len,
          z: pose.position.z / len,
        };
        const flat = {
          x: pose.look.x - up.x * (pose.look.x * up.x + pose.look.y * up.y + pose.look.z * up.z),
          y: pose.look.y - up.y * (pose.look.x * up.x + pose.look.y * up.y + pose.look.z * up.z),
          z: pose.look.z - up.z * (pose.look.x * up.x + pose.look.y * up.y + pose.look.z * up.z),
        };
        let heading = flat;
        let headingLen = Math.hypot(flat.x, flat.y, flat.z);
        if (headingLen < 0.2) {
          heading = { x: -up.z, y: 0, z: up.x };
          const radial = heading.x * up.x + heading.y * up.y + heading.z * up.z;
          heading = {
            x: heading.x - up.x * radial,
            y: heading.y - up.y * radial,
            z: heading.z - up.z * radial,
          };
          headingLen = Math.hypot(heading.x, heading.y, heading.z);
        }
        if (headingLen < 1e-6) return;
        pose.look = {
          x: heading.x / headingLen,
          y: heading.y / headingLen,
          z: heading.z / headingLen,
        };
      },
      aimDownhill: () => {
        const planet = planetRef.current;
        const body = explore.current.mode === "walk" ? explore.current.body : null;
        if (!planet || !body) return;
        const ground = queryGround(planet, body.position);
        const up = ground.direction;
        const normal = ground.normal;
        const along = normal.x * up.x + normal.y * up.y + normal.z * up.z;
        let heading = {
          x: normal.x - up.x * along,
          y: normal.y - up.y * along,
          z: normal.z - up.z * along,
        };
        let headingLen = Math.hypot(heading.x, heading.y, heading.z);
        if (headingLen < 0.08) {
          heading = { x: -up.z, y: 0, z: up.x };
          const radial = heading.x * up.x + heading.y * up.y + heading.z * up.z;
          heading = {
            x: heading.x - up.x * radial,
            y: heading.y - up.y * radial,
            z: heading.z - up.z * radial,
          };
          headingLen = Math.hypot(heading.x, heading.y, heading.z);
        } else {
          heading = { x: -heading.x, y: -heading.y, z: -heading.z };
        }
        if (headingLen < 1e-6) return;
        body.look = {
          x: heading.x / headingLen,
          y: heading.y / headingLen,
          z: heading.z / headingLen,
        };
      },
      lightHere: () => {
        const planet = planetRef.current;
        if (!planet) return;
        const mode = explore.current.mode;
        const source =
          mode === "walk"
            ? explore.current.body.position
            : mode === "fly"
              ? explore.current.fly.position
              : frameRef.current?.up;
        if (!source) return;
        const len = Math.hypot(source.x, source.y, source.z) || 1;
        const up = { x: source.x / len, y: source.y / len, z: source.z / len };
        const period = planet.params.rotationPeriod * 3600;
        let bestTime = 0;
        let best = -2;
        for (let step = 0; step < 72; step++) {
          const time = (step / 72) * period;
          const sun = sunDirection(planet.params.axialTilt, planet.params.rotationPeriod, time);
          const elev = up.x * sun.x + up.y * sun.y + up.z * sun.z;
          if (elev > best) {
            best = elev;
            bestTime = time;
          }
        }
        timeRef.current = bestTime;
      },
      landOnScatter: (biomeId: number, kind: ScatterStandKind) => {
        const planet = planetRef.current;
        if (!planet) return false;
        const found = findScatterStand(planet, biomeId, kind);
        if (!found) return false;
        const ground = queryGround(planet, found.direction);
        const distance = ground.terrainRadius + 4;
        explore.current.body = landBody(
          {
            x: found.direction.x * distance,
            y: found.direction.y * distance,
            z: found.direction.z * distance,
          },
          found.heading,
          ground,
        );
        explore.current.mode = "walk";
        return true;
      },
      landOnBiome: (biomeId: number) => {
        const planet = planetRef.current;
        if (!planet) return false;
        let best: { direction: Vec3; slope: number } | null = null;
        let fallback: { direction: Vec3; slope: number } | null = null;
        const rows = 28;
        const cols = 56;
        const sea = effectiveSeaLevel(planet.params);
        for (let row = 2; row < rows - 1; row += 1) {
          const phi = (row / rows) * Math.PI;
          for (let col = 0; col < cols; col += 1) {
            const theta = (col / cols) * Math.PI * 2;
            const hit = queryGround(planet, spherical(1, theta, phi));
            if (hit.biomeId !== biomeId || hit.waterDepth > 0.3 || hit.slope > 0.42) continue;
            const altitude = hit.terrainHeight - sea;
            if (!fallback || hit.slope < fallback.slope) {
              fallback = { direction: hit.direction, slope: hit.slope };
            }
            if (altitude < 40 || altitude > 1_400) continue;
            if (!best || hit.slope < best.slope)
              best = { direction: hit.direction, slope: hit.slope };
          }
        }
        best = best ?? fallback;
        if (!best) return false;
        const ground = queryGround(planet, best.direction);
        const distance = ground.terrainRadius + 4;
        explore.current.body = landBody(
          {
            x: best.direction.x * distance,
            y: best.direction.y * distance,
            z: best.direction.z * distance,
          },
          { x: -best.direction.z, y: 0, z: best.direction.x },
          ground,
        );
        explore.current.mode = "walk";
        return true;
      },
      pitchLook: (radians: number) => {
        const pose = explore.current.mode === "walk" ? explore.current.body : null;
        if (!pose) return;
        const len = Math.hypot(pose.position.x, pose.position.y, pose.position.z) || 1;
        const up = { x: pose.position.x / len, y: pose.position.y / len, z: pose.position.z / len };
        const cos = Math.cos(radians);
        const sin = Math.sin(radians);
        const look = {
          x: pose.look.x * cos - up.x * sin,
          y: pose.look.y * cos - up.y * sin,
          z: pose.look.z * cos - up.z * sin,
        };
        const lookLen = Math.hypot(look.x, look.y, look.z) || 1;
        pose.look = { x: look.x / lookLen, y: look.y / lookLen, z: look.z / lookLen };
      },
      aimInland: () => {
        const planet = planetRef.current;
        const pose = explore.current.mode === "walk" ? explore.current.body : null;
        if (!planet || !pose) return false;
        const len = Math.hypot(pose.position.x, pose.position.y, pose.position.z) || 1;
        const up = {
          x: pose.position.x / len,
          y: pose.position.y / len,
          z: pose.position.z / len,
        };
        const here = queryGround(planet, up);
        let hx = -up.z;
        let hy = 0;
        let hz = up.x;
        if (Math.hypot(hx, hy, hz) < 0.2) {
          hx = 0;
          hy = -up.z;
          hz = up.y;
        }
        const radial = hx * up.x + hy * up.y + hz * up.z;
        const sx = hx - up.x * radial;
        const sy = hy - up.y * radial;
        const sz = hz - up.z * radial;
        const sl = Math.hypot(sx, sy, sz) || 1;
        const tangent = { x: sx / sl, y: sy / sl, z: sz / sl };
        const bitangent = {
          x: up.y * tangent.z - up.z * tangent.y,
          y: up.z * tangent.x - up.x * tangent.z,
          z: up.x * tangent.y - up.y * tangent.x,
        };
        const radius = planet.params.radius;
        const scoreHeading = (yaw: number) => {
          const c = Math.cos(yaw);
          const s = Math.sin(yaw);
          const heading = {
            x: tangent.x * c + bitangent.x * s,
            y: tangent.y * c + bitangent.y * s,
            z: tangent.z * c + bitangent.z * s,
          };
          let score = 0;
          for (const meters of [12, 28, 55]) {
            const hit = queryGround(planet, {
              x: up.x * radius + heading.x * meters,
              y: up.y * radius + heading.y * meters,
              z: up.z * radius + heading.z * meters,
            });
            if (hit.biomeId === here.biomeId) score += 3;
            if (hit.waterDepth < 0.25) score += 2;
            if (hit.slope < 0.55) score += 1;
            if (hit.terrainHeight - effectiveSeaLevel(planet.params) > 30) score += 2;
          }
          return { heading, score };
        };
        let best = scoreHeading(0);
        for (let step = 1; step < 24; step += 1) {
          const next = scoreHeading((step / 24) * Math.PI * 2);
          if (next.score > best.score) best = next;
        }
        const stand = {
          x: up.x * radius - best.heading.x * 16,
          y: up.y * radius - best.heading.y * 16,
          z: up.z * radius - best.heading.z * 16,
        };
        const backHit = queryGround(planet, stand);
        const useStand = backHit.biomeId === here.biomeId && backHit.waterDepth < 0.35;
        const ground = useStand ? backHit : here;
        const distance = ground.terrainRadius + 4;
        const dir = ground.direction;
        explore.current.body = landBody(
          { x: dir.x * distance, y: dir.y * distance, z: dir.z * distance },
          best.heading,
          ground,
        );
        return true;
      },
      setInput: (forward: number, sprint: boolean) => {
        scriptedRef.current = {
          forward: Math.max(-1, Math.min(1, forward)),
          sprint,
        };
      },
      clearInput: () => {
        scriptedRef.current = { forward: 0, sprint: false };
      },
    };
    const host = window as Window & {
      __planetCamera?: PlanetCameraApi;
      __planetShot?: typeof shot;
      __planetExplore?: typeof exploreApi;
    };
    host.__planetCamera = api;
    host.__planetShot = shot;
    host.__planetExplore = exploreApi;
    return () => {
      if (host.__planetCamera === api) delete host.__planetCamera;
      if (host.__planetShot === shot) delete host.__planetShot;
      if (host.__planetExplore === exploreApi) delete host.__planetExplore;
    };
  }, []);

  useFrame((_, delta) => {
    if (!(camera instanceof PerspectiveCamera)) return;
    const step = Math.min(delta, 0.05);
    timeRef.current += step * timeScaleRef.current;
    windTimeRef.current += step;
    const active = planetRef.current;
    if (!active) return;
    const radius = active.params.radius;
    const keys = keysRef.current;
    const flying = explore.current.mode === "fly";
    const scripted = scriptedRef.current;
    const input: ControlInput = {
      forward: Math.max(
        -1,
        Math.min(1, (keys.has("KeyW") ? 1 : 0) - (keys.has("KeyS") ? 1 : 0) + scripted.forward),
      ),
      strafe: (keys.has("KeyD") ? 1 : 0) - (keys.has("KeyA") ? 1 : 0),
      vertical: flying
        ? (keys.has("Space") ? 1 : 0) - (keys.has("KeyC") || keys.has("ControlLeft") ? 1 : 0)
        : 0,
      jump: edgeRef.current.jump,
      sprint: keys.has("ShiftLeft") || keys.has("ShiftRight") || scripted.sprint,
      lookYaw: -pointerRef.current.x * LOOK_SPEED,
      lookPitch: -pointerRef.current.y * LOOK_SPEED,
      dt: Math.min(delta, 0.05),
      toggleFly: edgeRef.current.fly,
      land: edgeRef.current.land,
    };
    edgeRef.current.fly = false;
    edgeRef.current.land = false;
    edgeRef.current.jump = false;
    pointerRef.current.x = 0;
    pointerRef.current.y = 0;
    const frame = stepExplore(explore.current, active, input);
    frameRef.current = frame;
    const cameraWorld = frame.cameraWorld;
    camera.up.set(frame.up.x, frame.up.y, frame.up.z);
    camera.position.set(0, 0, 0);
    camera.lookAt(frame.look.x, frame.look.y, frame.look.z);
    const clearance = Math.max(1, frame.altitude);
    const near =
      frame.mode === "orbit" && frame.altitude > 80
        ? Math.max(0.2, Math.min(clearance * 0.1, 2_000))
        : 0.12;
    const shell = radius + effectiveSeaLevel(active.params) + active.params.atmosphereThickness;
    const distance = Math.hypot(cameraWorld.x, cameraWorld.y, cameraWorld.z);
    const relief = terrainRelief(active.params);
    camera.near = near;
    camera.far = Math.max(camera.near + 1, distance + shell + relief + 2_000);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();

    const sun = sunDirection(
      active.params.axialTilt,
      active.params.rotationPeriod,
      timeRef.current,
    );
    const radial = Math.hypot(cameraWorld.x, cameraWorld.y, cameraWorld.z) || 1;
    const viewDir = {
      x: cameraWorld.x / radial,
      y: cameraWorld.y / radial,
      z: cameraWorld.z / radial,
    };
    const sampled = sampleWeather(active.params, viewDir, timeRef.current);
    const pole = magneticPole(active.params);
    const weatherView = sampled
      ? {
          rain: sampled.rain,
          snow: sampled.snow,
          fog: sampled.fog,
          haze: sampled.haze,
          dust: sampled.dust,
          storm: sampled.storm,
          lightning: sampled.lightning,
          aurora: sampled.aurora,
          windSpeed: sampled.windSpeed,
          windX: sampled.windX,
          windY: sampled.windY,
          windZ: sampled.windZ,
          poleX: pole.x,
          poleY: pole.y,
          poleZ: pole.z,
          altitude: frame.altitude,
          upX: frame.up.x,
          upY: frame.up.y,
          upZ: frame.up.z,
          biomeId: frame.biomeId,
        }
      : null;
    const close = groundWeatherFade(frame.altitude);
    if (!weatherView || close <= 0) {
      scene.fog = null;
    } else {
      const dust = weatherView.dust;
      const haze = weatherView.haze;
      const mist = weatherView.fog;
      const weight = dust + haze + mist + 0.001;
      fog.color.setRGB(
        (0.58 * mist + 0.62 * dust + 0.86 * haze) / weight,
        (0.64 * mist + 0.48 * dust + 0.72 * haze) / weight,
        (0.7 * mist + 0.3 * dust + 0.52 * haze) / weight,
      );
      // Thick enough that a few hundred meters disappear, thin enough that the ground under the camera stays readable.
      fog.density = (mist * 0.0055 + dust * 0.007 + haze * 0.0035) * close;
      scene.fog = fog.density > 0.0005 ? fog : null;
    }
    if (hudRef.current) {
      hudRef.current.textContent = formatExploreHud({
        mode: frame.mode,
        altitude: frame.altitude,
        speed: frame.speed,
        biome: biomeDebugId(frame.biomeId),
        timeOfDay: formatClock(localSolarHours(frame.up, sun, spinAxis(active.params.axialTilt))),
        weather: formatWeather(sampled),
      });
    }

    const manager = managerRef.current;
    if (!manager) return;
    const lodInput = {
      cameraPosition: cameraWorld,
      radius,
      fovY: (camera.fov * Math.PI) / 180,
      screenHeight: Math.max(1, size.height * gl.getPixelRatio()),
      relief,
      groundRadius: frame.groundRadius,
    };
    const selectStarted = performance.now();
    const plan = selectChunkPlan(lodInput);
    const retainStarted = performance.now();
    source.retain(plan.chunks, lodInput, plan.scores);
    const syncStarted = performance.now();
    visualsRef.current?.update({
      params: active.params,
      timeSeconds: timeRef.current,
      cameraWorld,
      camera,
      weather: weatherView,
      cloudField: weatherCloudField(active.params),
    });
    const profile = scatterQualityProfile(qualityRef.current);
    const stats = manager.sync({
      selection: plan.chunks,
      cameraWorld,
      camera,
      cacheKey: terrainCacheKey(channelRef.current, active.params),
      planetRadius: radius,
      relief,
      wetness: (sampled?.rain ?? 0) * close,
      snowCover: (sampled?.snow ?? 0) * close,
      sunDirection: sun,
      atmosphereDensity: active.params.atmosphereDensity,
      surfaceDetail: active.params.surfaceDetail * profile.detailScale,
      scatterRadius: active.params.scatterRadius * profile.radiusScale,
      canopyStrength: active.params.vegetationDensity > 0 ? 1 : 0,
    });
    const scatterStats = scatterRef.current?.update({
      cameraWorld,
      drawRadius: active.params.scatterRadius * profile.radiusScale,
      budgetScale: profile.budgetScale,
      lodScale: profile.lodScale,
      grass: profile.grass,
      wind: active.params.windSway,
      time: windTimeRef.current,
      show: channelRef.current === "terrain",
    }) ?? { instances: 0, draws: 0 };
    if (statsRef.current) statsRef.current.textContent = formatChunkStats(stats);
    const finished = performance.now();
    const perfHost = window as Window & {
      __planetPerf?: {
        selectMs: number;
        retainMs: number;
        syncMs: number;
        drawCalls: number;
        triangles: number;
        scatterInstances: number;
        scatterDraws: number;
      };
    };
    const previous = perfHost.__planetPerf;
    perfHost.__planetPerf = {
      selectMs: Math.max(previous?.selectMs ?? 0, retainStarted - selectStarted),
      retainMs: Math.max(previous?.retainMs ?? 0, syncStarted - retainStarted),
      syncMs: Math.max(previous?.syncMs ?? 0, finished - syncStarted),
      drawCalls: gl.info.render.calls,
      triangles: gl.info.render.triangles,
      scatterInstances: scatterStats.instances,
      scatterDraws: scatterStats.draws,
    };
  });

  return <primitive object={root} />;
}
