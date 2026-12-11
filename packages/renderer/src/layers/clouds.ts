import {
  BackSide,
  ClampToEdgeWrapping,
  DataTexture,
  FrontSide,
  LinearFilter,
  Mesh,
  NoColorSpace,
  RGBAFormat,
  RepeatWrapping,
  ShaderMaterial,
  SphereGeometry,
  UnsignedByteType,
  Vector3,
} from "three";
import type { Group } from "three";
import { atmosphereRadii, cloudShellRadius } from "../lighting";
import type { PlanetLayer, PlanetRenderState } from "./types";

const CLOUD_VERTEX = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const CLOUD_FRAGMENT = /* glsl */ `
  uniform vec3 uCenter;
  uniform vec3 uSun;
  uniform float uTime;
  uniform float uCoverage;
  uniform float uDensity;
  uniform float uRadius;
  uniform float uInner;
  uniform sampler2D uWeather;
  uniform float uHasField;
  uniform float uStormFrequency;
  uniform float uWindStrength;
  uniform float uWeatherIntensity;
  varying vec3 vWorld;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.13));
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float valueNoise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i), hash(i + vec3(1.0, 0.0, 0.0)), f.x),
          mix(hash(i + vec3(0.0, 1.0, 0.0)), hash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
      mix(mix(hash(i + vec3(0.0, 0.0, 1.0)), hash(i + vec3(1.0, 0.0, 1.0)), f.x),
          mix(hash(i + vec3(0.0, 1.0, 1.0)), hash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
      f.z);
  }

  float fbm(vec3 p) {
    float sum = 0.0;
    float amp = 0.5;
    for (int i = 0; i < 5; i++) {
      sum += valueNoise(p) * amp;
      p = p * 2.02 + vec3(1.7, 9.2, 2.4);
      amp *= 0.5;
    }
    return sum;
  }

  vec3 windFromDir(vec3 dir) {
    float absLat = abs(degrees(asin(clamp(dir.y, -1.0, 1.0))));
    float hemi = dir.y >= 0.0 ? 1.0 : -1.0;
    vec2 cell = absLat < 30.0 ? vec2(-hemi * 0.55, -0.83)
      : absLat < 60.0 ? vec2(hemi * 0.45, 0.89)
      : vec2(-hemi * 0.4, -0.92);
    cell /= max(length(cell), 1e-4);
    vec3 north = vec3(-dir.x * dir.y, 1.0 - dir.y * dir.y, -dir.z * dir.y);
    float nl = length(north);
    if (nl < 1e-4) return vec3(0.0);
    north /= nl;
    vec3 east = cross(dir, north);
    return north * cell.x + east * cell.y;
  }

  vec2 equirect(vec3 dir) {
    float lon = atan(dir.z, dir.x);
    float lat = asin(clamp(dir.y, -1.0, 1.0));
    return vec2(lon / (2.0 * 3.14159265) + 0.5, 0.5 - lat / 3.14159265);
  }

  vec3 toSrgb(vec3 c) {
    return pow(max(c, vec3(0.0)), vec3(0.454545));
  }

  void main() {
    vec3 dir = normalize(vWorld - uCenter);
    vec4 field = texture2D(uWeather, equirect(dir));
    float coverMean = uHasField > 0.5 ? field.r : uCoverage;
    float moisture = uHasField > 0.5 ? field.g : 0.55;
    vec3 wind = windFromDir(dir);
    // Same drift rate as STORM_DRIFT_PER_SECOND in the engine.
    float drift = uTime * 0.0016 * uWindStrength;
    float shape = fbm(dir * 3.2 + wind * drift);
    float stormNoise = fbm(dir * 1.8 + wind * drift + vec3(9.2, 1.7, 4.4));
    float storm = smoothstep(0.58, 0.8, stormNoise);
    storm *= smoothstep(0.0, 0.25, uStormFrequency) * smoothstep(0.12, 0.48, moisture);
    storm *= clamp(uWeatherIntensity, 0.0, 1.0);
    float cover = clamp(coverMean + storm * (0.4 + 0.6 * uCoverage), 0.0, 1.0);
    float edge = mix(0.78, 0.2, cover);
    float mask = smoothstep(edge, edge + 0.16, shape);
    if (mask <= 0.001 || uDensity <= 0.0) discard;
    float ndl = dot(dir, normalize(uSun));
    float clearance = sqrt(max(1.0 - (uInner * uInner) / max(uRadius * uRadius, 1.0), 0.0));
    float shadowMu = -clearance;
    float sunVis = smoothstep(shadowMu, 0.18, ndl);
    vec3 dayColor = vec3(0.95, 0.96, 0.98);
    vec3 sunsetColor = vec3(0.90, 0.38, 0.18);
    vec3 nightColor = vec3(0.012, 0.016, 0.034);
    vec3 stormColor = vec3(0.45, 0.48, 0.55);
    vec3 litColor = mix(sunsetColor, dayColor, smoothstep(shadowMu, 0.28, ndl));
    litColor = mix(litColor, stormColor, storm * 0.55);
    float shade = 0.72 + 0.28 * shape;
    vec3 color = mix(nightColor, litColor, sunVis) * shade;
    float alpha = mask * uDensity * mix(0.45, 1.0, sunVis);
    gl_FragColor = vec4(toSrgb(color), alpha);
  }
`;

export function createCloudLayer(parent: Group): PlanetLayer {
  const geometry = new SphereGeometry(1, 80, 56);
  const center = new Vector3();
  const sun = new Vector3();
  const weatherData = new Uint8Array(4);
  const weatherTexture = new DataTexture(weatherData, 1, 1, RGBAFormat, UnsignedByteType);
  weatherTexture.wrapS = RepeatWrapping;
  weatherTexture.wrapT = ClampToEdgeWrapping;
  weatherTexture.magFilter = LinearFilter;
  weatherTexture.minFilter = LinearFilter;
  weatherTexture.generateMipmaps = false;
  weatherTexture.colorSpace = NoColorSpace;
  weatherTexture.needsUpdate = true;
  const material = new ShaderMaterial({
    uniforms: {
      uCenter: { value: center },
      uSun: { value: sun },
      uTime: { value: 0 },
      uCoverage: { value: 0.5 },
      uDensity: { value: 0.6 },
      uRadius: { value: 1 },
      uInner: { value: 1 },
      uWeather: { value: weatherTexture },
      uHasField: { value: 0 },
      uStormFrequency: { value: 0.65 },
      uWindStrength: { value: 1 },
      uWeatherIntensity: { value: 1 },
    },
    vertexShader: CLOUD_VERTEX,
    fragmentShader: CLOUD_FRAGMENT,
    transparent: true,
    depthWrite: false,
    side: FrontSide,
    toneMapped: false,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = "clouds";
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  parent.add(mesh);
  let uploaded: Uint8Array | null = null;

  return {
    name: "clouds",
    update(state: PlanetRenderState): void {
      const air = state.params.atmosphereDensity > 0;
      const visible =
        air &&
        state.params.cloudDensity > 0 &&
        (state.params.cloudCoverage > 0 || state.params.stormFrequency > 0);
      mesh.visible = visible;
      if (!visible) return;
      const radius = cloudShellRadius(state.params);
      center.set(-state.cameraWorld.x, -state.cameraWorld.y, -state.cameraWorld.z);
      sun.set(state.sunDirection.x, state.sunDirection.y, state.sunDirection.z);
      const { uniforms } = material;
      const time = uniforms.uTime;
      const coverage = uniforms.uCoverage;
      const density = uniforms.uDensity;
      const radiusUniform = uniforms.uRadius;
      const inner = uniforms.uInner;
      const storm = uniforms.uStormFrequency;
      const wind = uniforms.uWindStrength;
      const intensity = uniforms.uWeatherIntensity;
      const hasField = uniforms.uHasField;
      if (time) time.value = state.params.weatherFrozen >= 0.5 ? 0 : state.timeSeconds;
      if (coverage) coverage.value = state.params.cloudCoverage;
      if (density) density.value = state.params.cloudDensity;
      if (radiusUniform) radiusUniform.value = radius;
      if (inner) inner.value = atmosphereRadii(state.params).inner;
      if (storm) storm.value = state.params.stormFrequency;
      if (wind) wind.value = state.params.windStrength;
      if (intensity) intensity.value = state.params.weatherIntensity;
      const field = state.cloudField;
      if (field && field.rgba !== uploaded) {
        weatherTexture.image = { data: field.rgba, width: field.width, height: field.height };
        weatherTexture.needsUpdate = true;
        weatherTexture.wrapS = RepeatWrapping;
        weatherTexture.wrapT = ClampToEdgeWrapping;
        uploaded = field.rgba;
        if (hasField) hasField.value = 1;
      }
      mesh.position.copy(center);
      mesh.scale.setScalar(radius);
      const radial = Math.hypot(state.cameraWorld.x, state.cameraWorld.y, state.cameraWorld.z);
      material.side = radial < radius ? BackSide : FrontSide;
    },
    dispose(): void {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
      weatherTexture.dispose();
    },
  };
}
