import { AmbientLight, Color, DirectionalLight, HemisphereLight } from "three";
import type { Group } from "three";
import { cameraInsideAtmosphere, directSunTransmittance, sunUpCosine } from "../lighting";
import type { PlanetLayer, PlanetRenderState } from "./types";

/**
 * Direct sun, plus sky fill.
 * The hemisphere's up axis is the sun, so slopes that face the sun get the
 * sky color and slopes that face away get a dim ground color. The terrain
 * shader adds a second fill from the sun angle at the point itself, because
 * a day-side hill facing away from the sun would otherwise match the night side.
 * From inside the atmosphere the beam takes the sunset tint; from orbit it
 * stays white so the day side is not globally red.
 */
export function createLightingLayer(parent: Group): PlanetLayer {
  const sun = new DirectionalLight("#fff6e8", 3.4);
  sun.name = "sun";
  sun.target.name = "sun-target";
  const ambient = new AmbientLight("#9eb0c8", 0.08);
  ambient.name = "sky-ambient";
  const skyFill = new HemisphereLight("#d5e4f8", "#121820", 0.28);
  skyFill.name = "sky-fill";
  parent.add(sun);
  parent.add(sun.target);
  parent.add(ambient);
  parent.add(skyFill);
  const color = new Color();

  return {
    name: "lighting",
    update(state: PlanetRenderState): void {
      sun.position.set(state.sunDirection.x, state.sunDirection.y, state.sunDirection.z);
      sun.target.position.set(0, 0, 0);
      skyFill.position.set(state.sunDirection.x, state.sunDirection.y, state.sunDirection.z);
      const inside = cameraInsideAtmosphere(state.cameraWorld, state.params);
      const tint = inside
        ? directSunTransmittance(state.params, sunUpCosine(state.cameraWorld, state.sunDirection))
        : { r: 1, g: 0.97, b: 0.92 };
      color.setRGB(tint.r, tint.g, tint.b);
      sun.color.copy(color);
      sun.intensity = inside ? 3.6 : 3.3;
      const airless = state.params.atmosphereDensity <= 0;
      ambient.color.set(airless ? "#2a2a2a" : "#8ea2bf");
      ambient.intensity = airless ? 0.03 : 0.08;
      skyFill.intensity = airless ? 0.04 : 0.28;
      skyFill.color.set(airless ? "#3a3a3a" : "#d5e4f8");
      skyFill.groundColor.set(airless ? "#141414" : "#121820");
    },
    dispose(): void {
      sun.removeFromParent();
      sun.target.removeFromParent();
      ambient.removeFromParent();
      skyFill.removeFromParent();
      sun.dispose();
      skyFill.dispose();
    },
  };
}
