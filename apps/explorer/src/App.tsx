import { Canvas } from "@react-three/fiber";
import { Leva } from "leva";
import { useRef } from "react";
import { DebugViewSelect } from "./DebugViewSelect";
import { QualitySelect } from "./QualitySelect";
import { ParamsPanel } from "./ParamsPanel";
import { PlanetScene } from "./PlanetScene";
import { SettingsBar } from "./SettingsBar";
import { TimeControl } from "./TimeControl";

// The default number box is 38px, which clips to four digits. Seed goes to
// 1_000_000 and radius to 500_000, so the box has to hold seven digits.
// The panel is a little wider so labels such as "Noise scale" are not cut off.
const panelTheme = {
  sizes: {
    rootWidth: "400px",
    controlWidth: "220px",
    numberInputMinWidth: "76px",
  },
};

export function App() {
  const statsRef = useRef<HTMLPreElement>(null);
  const hudRef = useRef<HTMLPreElement>(null);
  return (
    <>
      <div className="viewport" role="application" aria-label="Planet viewport">
        <Canvas
          camera={{ position: [0, 0, 0], fov: 45, near: 1, far: 1_000_000 }}
          dpr={[1, 2]}
          gl={{ preserveDrawingBuffer: true }}
        >
          <color attach="background" args={["#000000"]} />
          <PlanetScene statsRef={statsRef} hudRef={hudRef} />
        </Canvas>
      </div>
      <Leva theme={panelTheme} titleBar={{ title: "Planet" }} />
      <ParamsPanel />
      <TimeControl />
      <div className="view-toolbar">
        <DebugViewSelect />
        <QualitySelect />
      </div>
      <div className="chunk-stats">
        <pre ref={statsRef} data-testid="chunk-stats" />
        <p>Drag to look. Scroll to descend. F flies, G lands, F takes off.</p>
      </div>
      <div className="explore-hud">
        <pre ref={hudRef} data-testid="explore-hud" />
      </div>
      <SettingsBar />
    </>
  );
}
