import {
  PLANET_PARAM_REGISTRY,
  applyPlanetPreset,
  clampPlanetParam,
  decodePlanetQuery,
  defaultPlanetParams,
  planetPreset,
  type DebugChannelId,
  type PlanetParamKey,
  type PlanetParams,
  type ScatterQuality,
} from "@planet/engine";
import { create } from "zustand";

/** Sim-seconds per real second. Not a planet parameter: time must not enter the engine. */
export const DEFAULT_TIME_SCALE = 10;
export const MAX_TIME_SCALE = 20_000;

interface PlanetState {
  params: PlanetParams;
  debugChannel: DebugChannelId;
  scatterQuality: ScatterQuality;
  timeScale: number;
  /** Bumped when params change from outside the slider panel, so leva rebuilds. */
  panelEpoch: number;
  setParam: (key: PlanetParamKey, value: number) => void;
  setDebugChannel: (channel: DebugChannelId) => void;
  setScatterQuality: (quality: ScatterQuality) => void;
  setTimeScale: (value: number) => void;
  replaceParams: (params: PlanetParams) => void;
  applyPreset: (id: string) => void;
  resetParams: () => void;
}

function clampTimeScale(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TIME_SCALE;
  return Math.min(MAX_TIME_SCALE, Math.max(0, value));
}

function initialParams(): PlanetParams {
  if (typeof window === "undefined") return defaultPlanetParams();
  return decodePlanetQuery(window.location.search);
}

function clampedParams(incoming: PlanetParams): PlanetParams {
  const next = defaultPlanetParams();
  for (const meta of PLANET_PARAM_REGISTRY) {
    next[meta.key] = clampPlanetParam(meta.key, incoming[meta.key]);
  }
  return next;
}

export const usePlanetStore = create<PlanetState>((set) => ({
  params: initialParams(),
  debugChannel: "terrain",
  scatterQuality: "medium",
  timeScale: DEFAULT_TIME_SCALE,
  panelEpoch: 0,
  setParam: (key, value) => {
    const next = clampPlanetParam(key, value);
    set((state) => {
      if (state.params[key] === next) return state;
      return { params: { ...state.params, [key]: next } };
    });
  },
  setDebugChannel: (channel) => {
    set((state) => {
      if (state.debugChannel === channel) return state;
      return { debugChannel: channel };
    });
  },
  setScatterQuality: (quality) => {
    set((state) => {
      if (state.scatterQuality === quality) return state;
      return { scatterQuality: quality };
    });
  },
  setTimeScale: (value) => {
    const next = clampTimeScale(value);
    set((state) => {
      if (state.timeScale === next) return state;
      return { timeScale: next };
    });
  },
  replaceParams: (params) => {
    set((state) => ({ params: clampedParams(params), panelEpoch: state.panelEpoch + 1 }));
  },
  applyPreset: (id) => {
    const preset = planetPreset(id);
    if (!preset) return;
    set((state) => ({
      params: applyPlanetPreset(state.params, preset),
      panelEpoch: state.panelEpoch + 1,
    }));
  },
  resetParams: () => {
    set((state) => ({ params: defaultPlanetParams(), panelEpoch: state.panelEpoch + 1 }));
  },
}));
