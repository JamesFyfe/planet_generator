import { PLANET_PARAM_REGISTRY, isPlanetParamKey } from "@planet/engine";
import { folder, useControls } from "leva";
import { useEffect } from "react";
import { controlsFromRegistry } from "./controls";
import { usePlanetStore } from "./store";

type LevaSet = (values: Record<string, number>) => void;

export function ParamsPanel() {
  const setParam = usePlanetStore((state) => state.setParam);
  const panelEpoch = usePlanetStore((state) => state.panelEpoch);

  const [, setLeva] = useControls(() => {
    const current = usePlanetStore.getState().params;
    const grouped = controlsFromRegistry();
    const next: Record<string, ReturnType<typeof folder>> = {};
    for (const [groupName, controls] of Object.entries(grouped)) {
      const fields: Record<string, object> = {};
      for (const [key, spec] of Object.entries(controls)) {
        const meta = PLANET_PARAM_REGISTRY.find((param) => param.key === key);
        fields[key] = {
          ...spec,
          value: meta ? current[meta.key] : spec.value,
          onChange: (value: number, _path: string, context: { initial: boolean }) => {
            // Rebuilding the panel replays the previous slider value with
            // initial:true, and leva does not copy `value` onto an input that
            // already exists. Writing that replay back puts the planet on
            // Earthlike again after every preset.
            if (context.initial) return;
            if (isPlanetParamKey(key)) setParam(key, value);
          },
        };
      }
      // folder() only infers a schema from an object literal. These fields are
      // built from the registry, so the cast is the handoff into leva.
      next[groupName] = folder(fields as Parameters<typeof folder>[0]);
    }
    return next;
    // panelEpoch is leva's dependency, not a React hook dependency. Changing it
    // rebuilds the controls after a preset or a JSON load.
  }, [panelEpoch]) as unknown as [unknown, LevaSet, unknown];

  useEffect(() => {
    const current = usePlanetStore.getState().params;
    const values: Record<string, number> = {};
    for (const meta of PLANET_PARAM_REGISTRY) values[meta.key] = current[meta.key];
    setLeva(values);
  }, [panelEpoch, setLeva]);

  return null;
}
