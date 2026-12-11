import {
  BackSide,
  AdditiveBlending,
  FrontSide,
  Mesh,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
} from "three";
import type { Group } from "three";
import { atmosphereRadii } from "../lighting";
import type { PlanetLayer, PlanetRenderState } from "./types";

const AURORA_VERTEX = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const AURORA_FRAGMENT = /* glsl */ `
  uniform vec3 uCenter;
  uniform vec3 uSun;
  uniform vec3 uPole;
  uniform float uTime;
  uniform float uStrength;
  varying vec3 vWorld;

  void main() {
    vec3 dir = normalize(vWorld - uCenter);
    float align = max(dot(dir, uPole), -dot(dir, uPole));
    float cap = smoothstep(0.72, 0.93, align);
    if (cap <= 0.001 || uStrength <= 0.0) discard;
    float curtain = 0.45 + 0.55 * sin(atan(dir.z, dir.x) * 8.0 + dir.y * 14.0 + uTime * 0.35);
    curtain *= 0.65 + 0.35 * sin(atan(dir.x, dir.z) * 15.0 - uTime * 0.22);
    float night = 1.0 - smoothstep(-0.08, 0.35, dot(dir, normalize(uSun)));
    float alpha = cap * curtain * night * uStrength;
    if (alpha < 0.02) discard;
    vec3 green = vec3(0.15, 0.95, 0.45);
    vec3 violet = vec3(0.45, 0.25, 0.95);
    vec3 color = mix(green, violet, smoothstep(0.78, 0.96, align));
    gl_FragColor = vec4(color, alpha);
  }
`;

export function createAuroraLayer(parent: Group): PlanetLayer {
  const geometry = new SphereGeometry(1, 64, 40);
  const center = new Vector3();
  const sun = new Vector3();
  const pole = new Vector3(0, 1, 0);
  const material = new ShaderMaterial({
    uniforms: {
      uCenter: { value: center },
      uSun: { value: sun },
      uPole: { value: pole },
      uTime: { value: 0 },
      uStrength: { value: 0 },
    },
    vertexShader: AURORA_VERTEX,
    fragmentShader: AURORA_FRAGMENT,
    transparent: true,
    depthWrite: false,
    side: FrontSide,
    toneMapped: false,
    blending: AdditiveBlending,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = "aurora";
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  parent.add(mesh);

  return {
    name: "aurora",
    update(state: PlanetRenderState): void {
      const weather = state.weather;
      const field =
        Math.max(0, state.params.magneticField) * Math.max(0, state.params.auroraStrength);
      const visible = weather !== null && field > 0 && state.params.atmosphereDensity > 0;
      mesh.visible = visible;
      if (!visible || !weather) return;
      const radii = atmosphereRadii(state.params);
      const radius = radii.inner + (radii.outer - radii.inner) * 0.82;
      center.set(-state.cameraWorld.x, -state.cameraWorld.y, -state.cameraWorld.z);
      sun.set(state.sunDirection.x, state.sunDirection.y, state.sunDirection.z);
      pole.set(weather.poleX, weather.poleY, weather.poleZ);
      const { uniforms } = material;
      const time = uniforms.uTime;
      const strength = uniforms.uStrength;
      if (time) time.value = state.params.weatherFrozen >= 0.5 ? 0 : state.timeSeconds;
      if (strength) {
        strength.value = Math.min(field, 2) * 0.55 * Math.min(state.params.atmosphereDensity, 1.5);
      }
      mesh.position.copy(center);
      mesh.scale.setScalar(Math.max(radius, 1));
      const radial = Math.hypot(state.cameraWorld.x, state.cameraWorld.y, state.cameraWorld.z);
      material.side = radial < radius ? BackSide : FrontSide;
    },
    dispose(): void {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}
