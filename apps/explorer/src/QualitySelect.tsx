import { SCATTER_QUALITIES, isScatterQuality } from "@planet/engine";
import { usePlanetStore } from "./store";

const LABELS: Record<(typeof SCATTER_QUALITIES)[number], string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

export function QualitySelect() {
  const quality = usePlanetStore((state) => state.scatterQuality);
  const setScatterQuality = usePlanetStore((state) => state.setScatterQuality);

  return (
    <label className="quality-select">
      Quality
      <select
        aria-label="Quality"
        data-testid="scatter-quality"
        value={quality}
        onChange={(event) => {
          const value = event.target.value;
          if (isScatterQuality(value)) setScatterQuality(value);
        }}
      >
        {SCATTER_QUALITIES.map((id) => (
          <option key={id} value={id}>
            {LABELS[id]}
          </option>
        ))}
      </select>
    </label>
  );
}
