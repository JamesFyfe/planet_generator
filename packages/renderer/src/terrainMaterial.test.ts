import { describe, expect, it } from "vitest";
import { ShaderLib } from "three";
import {
  applyTerrainShader,
  createTerrainMaterial,
  type TerrainShaderSource,
} from "./terrainMaterial";

describe("terrain material", () => {
  it("colors by slope in the shader and samples a triplanar map", () => {
    const terrain = createTerrainMaterial();
    const shader: TerrainShaderSource = {
      vertexShader: ShaderLib.standard.vertexShader,
      fragmentShader: ShaderLib.standard.fragmentShader,
      uniforms: {},
    };
    applyTerrainShader(shader, terrain.uniforms);
    expect(shader.vertexShader).toContain("attribute float slope");
    expect(shader.vertexShader).toContain("attribute float seaHeight");
    expect(shader.vertexShader).toContain("attribute float biomeId");
    expect(shader.vertexShader).toContain("attribute float materialId");
    expect(shader.fragmentShader).toContain("paletteLookup");
    expect(shader.fragmentShader).toContain("uBiomePalette");
    expect(shader.vertexShader).toContain("uniform vec3 uCameraWorld");
    expect(shader.vertexShader).toContain("vWorldPos = eye + uCameraWorld;");
    expect(shader.vertexShader).toContain("vGrainPos = eye + uGrainCamera;");
    expect(shader.vertexShader).toContain("vSaltPos = eye + uSaltCamera;");
    expect(shader.uniforms.uGrainCamera).toBe(terrain.uniforms.uGrainCamera);
    expect(shader.uniforms.uSaltCamera).toBe(terrain.uniforms.uSaltCamera);
    expect(shader.fragmentShader).toContain("uniform vec3 uSunDirection");
    expect(shader.fragmentShader).toContain("irradiance += vec3(0.62, 0.70, 0.82)");
    expect(shader.uniforms.uSunDirection).toBe(terrain.uniforms.uSunDirection);
    expect(shader.fragmentShader).toContain("sampleTriplanar");
    expect(shader.fragmentShader).toContain("smoothstep(0.28, 0.72, slopeAngle)");
    expect(shader.fragmentShader).toContain("stratumBands");
    expect(shader.fragmentShader).toContain("abs(vMaterialId - 5.0) < 0.5");
    expect(shader.fragmentShader).toContain("abs(vMaterialId - 6.0) < 0.5");
    expect(shader.fragmentShader).toContain("abs(vMaterialId - 7.0) < 0.5");
    expect(shader.fragmentShader).toContain("saltCracks");
    expect(shader.fragmentShader).toContain("abs(vMaterialId - 8.0) < 0.5");
    expect(shader.vertexShader).toContain("attribute float riverMask");
    expect(shader.fragmentShader).toContain("vRiverMask");
    expect(shader.fragmentShader).toContain("uTriplanarMap");
    expect(shader.fragmentShader).toContain("uWetness");
    expect(shader.fragmentShader).toContain("uSnowCover");
    expect(shader.fragmentShader).toContain("biomeCanopy");
    expect(shader.fragmentShader).toContain("uScatterRadius");
    expect(shader.vertexShader).toContain("attribute float canopy");
    expect(shader.vertexShader).toContain("vCanopy = canopy");
    expect(shader.fragmentShader).toContain("materialGlow");
    expect(shader.fragmentShader).toContain(
      "totalEmissiveRadiance += vec3(1.15, 0.32, 0.04) * materialGlow(vMaterialId);",
    );
    expect(shader.uniforms.uTriplanarMap).toBe(terrain.uniforms.uTriplanarMap);
    expect(shader.uniforms.uCameraWorld).toBe(terrain.uniforms.uCameraWorld);
    terrain.material.dispose();
    expect(shader.fragmentShader).toContain("uSurfaceDetail");
    expect(shader.fragmentShader).toContain("detailFade");
    expect(shader.fragmentShader).toContain("uDetailMap");
    expect(shader.vertexShader).toContain("vEyePos = eye;");
    terrain.texture.dispose();
    terrain.detailTexture.dispose();
    terrain.biomeTexture.dispose();
    terrain.materialTexture.dispose();
  });
});
