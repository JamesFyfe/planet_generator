import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Line,
  LineBasicMaterial,
  Mesh,
  NormalBlending,
  PlaneGeometry,
  Points,
  ShaderMaterial,
  Vector3,
} from "three";
import type { Group } from "three";
import type { PlanetLayer, PlanetRenderState, WeatherView } from "./types";

const PARTICLE_COUNT = 1800;

const PARTICLE_VERTEX = /* glsl */ `
  attribute float aSeed;
  attribute float aKind;
  uniform float uTime;
  uniform vec3 uUp;
  uniform vec3 uWind;
  uniform float uBox;
  uniform float uHeight;
  varying float vKind;
  varying vec2 vStreak;

  void main() {
    vec3 up = normalize(uUp);
    vec3 ref = abs(up.y) > 0.92 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 east = normalize(cross(ref, up));
    vec3 north = cross(up, east);
    float angle = fract(aSeed * 3.17) * 6.2831853;
    float radius = sqrt(fract(aSeed * 9.31)) * uBox;
    float fallSpeed = aKind < 0.5 ? 16.0 : (aKind < 1.5 ? 2.6 : 5.5);
    float windScale = aKind < 0.5 ? 0.45 : (aKind < 1.5 ? 0.7 : 1.15);
    float fall = fract(fract(aSeed * 1.71) - uTime * fallSpeed / max(uHeight, 1.0));
    float alongE = dot(uWind, east) * uTime * windScale;
    float alongN = dot(uWind, north) * uTime * windScale;
    float e = mod(cos(angle) * radius + alongE + uBox, uBox * 2.0) - uBox;
    float n = mod(sin(angle) * radius + alongN + uBox, uBox * 2.0) - uBox;
    vec3 pos = east * e + north * n - up * (fall * uHeight - uHeight * 0.18);
    vec3 fallDir = -up * fallSpeed + uWind * windScale;
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
    vec4 ahead = projectionMatrix * modelViewMatrix * vec4(pos + fallDir * 0.35, 1.0);
    vStreak = ahead.xy / max(ahead.w, 0.0001) - clip.xy / max(clip.w, 0.0001);
    vKind = aKind;
    gl_Position = clip;
    gl_PointSize = aKind < 0.5 ? 14.0 : (aKind < 1.5 ? 18.0 : 16.0);
  }
`;

const PARTICLE_FRAGMENT = /* glsl */ `
  uniform float uRain;
  uniform float uSnow;
  uniform float uDust;
  varying float vKind;
  varying vec2 vStreak;

  void main() {
    vec2 pc = gl_PointCoord - 0.5;
    float amount = vKind < 0.5 ? uRain : (vKind < 1.5 ? uSnow : uDust);
    if (amount < 0.02) discard;
    float alpha;
    vec3 color;
    if (vKind < 0.5) {
      vec2 dir = normalize(vStreak + vec2(0.0002, 0.35));
      float along = dot(pc, dir);
      float across = dot(pc, vec2(-dir.y, dir.x));
      alpha = smoothstep(0.08, 0.0, abs(across)) * smoothstep(0.5, 0.08, abs(along));
      color = vec3(0.74, 0.82, 0.92);
      alpha *= 0.62 * clamp(amount, 0.0, 1.0);
    } else if (vKind < 1.5) {
      float flake = length(pc);
      alpha = smoothstep(0.48, 0.08, flake) * 0.9 * clamp(amount, 0.0, 1.0);
      color = vec3(0.96, 0.98, 1.0);
    } else {
      float mote = length(pc);
      alpha = smoothstep(0.5, 0.02, mote) * 0.42 * clamp(amount, 0.0, 1.0);
      color = vec3(0.76, 0.58, 0.32);
    }
    if (alpha < 0.015) discard;
    gl_FragColor = vec4(color, alpha);
  }
`;

const GRASS_VERTEX = /* glsl */ `
  attribute float aPhase;
  uniform float uTime;
  uniform vec3 uWind;
  uniform float uSway;
  uniform vec3 uColor;
  varying vec3 vColor;
  varying float vShade;

  void main() {
    float height = uv.y;
    vec3 swayed = position + uWind * sin(uTime * (1.4 + uSway) + aPhase) * height * uSway;
    vColor = uColor;
    vShade = 0.55 + 0.45 * height;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(swayed, 1.0);
  }
`;

const GRASS_FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vShade;

  void main() {
    gl_FragColor = vec4(vColor * vShade, 0.92);
  }
`;

const FLASH_VERTEX = /* glsl */ `
  void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FLASH_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uAlpha;
  void main() {
    gl_FragColor = vec4(uColor, uAlpha);
  }
`;

function hashUnit(index: number): number {
  let n = Math.imul(index + 1, 374761393);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function localAmount(altitude: number): number {
  const span = altitude - 80;
  if (span <= 0) return 1;
  if (span >= 2800) return 0;
  const t = span / 2800;
  return 1 - t * t * (3 - 2 * t);
}

/** How much grass this biome should show. Oceans, ice, desert, and rock stay bare. */
export function vegetationDensity(biomeId: number): number {
  switch (biomeId) {
    case 2:
      return 0.35;
    case 3:
      return 0.9;
    case 4:
      return 1;
    case 5:
      return 0.85;
    case 6:
      return 0.4;
    case 8:
      return 1;
    case 9:
      return 0.22;
    case 10:
      return 0.7;
    default:
      return 0;
  }
}

function vegetationColor(biomeId: number): Color {
  switch (biomeId) {
    case 8:
      return new Color(0.07, 0.36, 0.1);
    case 3:
      return new Color(0.1, 0.3, 0.16);
    case 6:
      return new Color(0.46, 0.42, 0.14);
    case 2:
      return new Color(0.4, 0.44, 0.3);
    case 10:
      return new Color(0.14, 0.38, 0.2);
    default:
      return new Color(0.22, 0.46, 0.16);
  }
}

/** Short deterministic flash. Frozen time (0) stays dark. */
export function lightningPulse(time: number): number {
  if (!Number.isFinite(time) || time === 0) return 0;
  const period = 6.5;
  const t = ((time % period) + period) % period;
  const strike = Math.exp(-((t - 1.15) ** 2) / 0.0032);
  const echo = Math.exp(-((t - 1.4) ** 2) / 0.009);
  return Math.min(1, strike + echo * 0.4);
}

function writeTufts(
  positions: Float32Array,
  uvs: Float32Array,
  phases: Float32Array,
  weather: WeatherView,
): void {
  const up = new Vector3(weather.upX, weather.upY, weather.upZ).normalize();
  const ref = Math.abs(up.y) > 0.92 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
  const east = new Vector3().crossVectors(ref, up).normalize();
  const north = new Vector3().crossVectors(up, east);
  const tufts = 28;
  let vertex = 0;
  const push = (point: Vector3, u: number, v: number, phase: number) => {
    const offset = vertex * 3;
    positions[offset] = point.x;
    positions[offset + 1] = point.y;
    positions[offset + 2] = point.z;
    uvs[vertex * 2] = u;
    uvs[vertex * 2 + 1] = v;
    phases[vertex] = phase;
    vertex += 1;
  };
  const corner = new Vector3();
  for (let i = 0; i < tufts; i++) {
    const angle = hashUnit(i) * Math.PI * 2;
    const radius = 1.5 + hashUnit(i + 40) * 12;
    const height = 0.35 + hashUnit(i + 80) * 0.85;
    const width = 0.08 + hashUnit(i + 120) * 0.1;
    const phase = hashUnit(i + 160) * Math.PI * 2;
    const root = east
      .clone()
      .multiplyScalar(Math.cos(angle) * radius)
      .addScaledVector(north, Math.sin(angle) * radius)
      .addScaledVector(up, -weather.altitude);
    for (let cross = 0; cross < 2; cross++) {
      const yaw = angle + cross * (Math.PI / 2);
      const right = east
        .clone()
        .multiplyScalar(Math.cos(yaw))
        .addScaledVector(north, Math.sin(yaw));
      const quad: Array<[number, number, number]> = [
        [-1, 0, 0],
        [1, 0, 1],
        [1, 1, 1],
        [-1, 0, 0],
        [1, 1, 1],
        [-1, 1, 0],
      ];
      for (const [side, v, u] of quad) {
        corner
          .copy(root)
          .addScaledVector(right, side * width)
          .addScaledVector(up, v * height);
        push(corner, u, v, phase);
      }
    }
  }
}

export function createWeatherLayer(parent: Group): PlanetLayer {
  const seeds = new Float32Array(PARTICLE_COUNT);
  const kinds = new Float32Array(PARTICLE_COUNT);
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    seeds[i] = hashUnit(i);
    kinds[i] = i < 1000 ? 0 : i < 1500 ? 1 : 2;
  }
  const particleGeometry = new BufferGeometry();
  particleGeometry.setAttribute(
    "position",
    new BufferAttribute(new Float32Array(PARTICLE_COUNT * 3), 3),
  );
  particleGeometry.setAttribute("aSeed", new BufferAttribute(seeds, 1));
  particleGeometry.setAttribute("aKind", new BufferAttribute(kinds, 1));
  const up = new Vector3(0, 1, 0);
  const wind = new Vector3();
  const particleMaterial = new ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uUp: { value: up },
      uWind: { value: wind },
      uBox: { value: 26 },
      uHeight: { value: 34 },
      uRain: { value: 0 },
      uSnow: { value: 0 },
      uDust: { value: 0 },
    },
    vertexShader: PARTICLE_VERTEX,
    fragmentShader: PARTICLE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    toneMapped: false,
  });
  const particles = new Points(particleGeometry, particleMaterial);
  particles.name = "weather-particles";
  particles.frustumCulled = false;
  particles.renderOrder = 8;
  parent.add(particles);

  const tuftVerts = 28 * 2 * 6;
  const grassPositions = new Float32Array(tuftVerts * 3);
  const grassUvs = new Float32Array(tuftVerts * 2);
  const grassPhases = new Float32Array(tuftVerts);
  const grassGeometry = new BufferGeometry();
  const grassPositionAttr = new BufferAttribute(grassPositions, 3);
  grassGeometry.setAttribute("position", grassPositionAttr);
  grassGeometry.setAttribute("uv", new BufferAttribute(grassUvs, 2));
  grassGeometry.setAttribute("aPhase", new BufferAttribute(grassPhases, 1));
  const grassColor = new Color(0.2, 0.45, 0.16);
  const grassWind = new Vector3();
  const grassMaterial = new ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uWind: { value: grassWind },
      uSway: { value: 0 },
      uColor: { value: grassColor },
    },
    vertexShader: GRASS_VERTEX,
    fragmentShader: GRASS_FRAGMENT,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    toneMapped: false,
  });
  const grass = new Mesh(grassGeometry, grassMaterial);
  grass.name = "weather-grass";
  grass.frustumCulled = false;
  grass.renderOrder = 6;
  parent.add(grass);

  const boltPositions = new Float32Array(8 * 3);
  const boltGeometry = new BufferGeometry();
  const boltAttr = new BufferAttribute(boltPositions, 3);
  boltGeometry.setAttribute("position", boltAttr);
  const boltMaterial = new LineBasicMaterial({ color: 0xd7e7ff, transparent: true, opacity: 0 });
  const bolt = new Line(boltGeometry, boltMaterial);
  bolt.name = "weather-lightning";
  bolt.frustumCulled = false;
  bolt.renderOrder = 9;
  parent.add(bolt);

  const flashMaterial = new ShaderMaterial({
    uniforms: {
      uColor: { value: new Color(0.75, 0.84, 1) },
      uAlpha: { value: 0 },
    },
    vertexShader: FLASH_VERTEX,
    fragmentShader: FLASH_FRAGMENT,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: AdditiveBlending,
    toneMapped: false,
  });
  const flash = new Mesh(new PlaneGeometry(2, 2), flashMaterial);
  flash.name = "weather-flash";
  flash.frustumCulled = false;
  flash.renderOrder = 20;
  let flashParent: PlanetRenderState["camera"] | null = null;

  return {
    name: "weather",
    update(state: PlanetRenderState): void {
      const weather = state.weather;
      const time = state.params.weatherFrozen >= 0.5 ? 0 : state.timeSeconds;
      const near = weather ? localAmount(weather.altitude) : 0;
      const rain = (weather?.rain ?? 0) * near;
      const snow = (weather?.snow ?? 0) * near;
      const dust = (weather?.dust ?? 0) * near;
      particles.visible = rain > 0.02 || snow > 0.02 || dust > 0.02;
      if (particles.visible && weather) {
        up.set(weather.upX, weather.upY, weather.upZ);
        wind.set(weather.windX, weather.windY, weather.windZ).multiplyScalar(weather.windSpeed);
        const uniforms = particleMaterial.uniforms;
        const uTime = uniforms.uTime;
        const uRain = uniforms.uRain;
        const uSnow = uniforms.uSnow;
        const uDust = uniforms.uDust;
        if (uTime) uTime.value = time;
        if (uRain) uRain.value = rain;
        if (uSnow) uSnow.value = snow;
        if (uDust) uDust.value = dust;
      }

      const density = weather ? vegetationDensity(weather.biomeId) : 0;
      const showGrass =
        weather !== null && density > 0 && weather.altitude < 55 && weather.altitude > 0.4;
      grass.visible = showGrass;
      if (showGrass && weather) {
        writeTufts(grassPositions, grassUvs, grassPhases, weather);
        grassPositionAttr.needsUpdate = true;
        const uvAttr = grassGeometry.getAttribute("uv");
        const phaseAttr = grassGeometry.getAttribute("aPhase");
        uvAttr.needsUpdate = true;
        phaseAttr.needsUpdate = true;
        grassGeometry.computeBoundingSphere();
        grassColor.copy(vegetationColor(weather.biomeId));
        const sway = Math.min(weather.windSpeed / 14, 1.4) * density;
        grassWind.set(weather.windX, weather.windY, weather.windZ);
        const uniforms = grassMaterial.uniforms;
        const uTime = uniforms.uTime;
        const uSway = uniforms.uSway;
        if (uTime) uTime.value = time;
        if (uSway) uSway.value = 0.08 + sway * 0.22;
      }

      const pulse = lightningPulse(time) * (weather?.lightning ?? 0) * near;
      const showBolt = pulse > 0.08;
      bolt.visible = showBolt;
      flash.visible = pulse > 0.04;
      if (showBolt && weather) {
        const radial = new Vector3(weather.upX, weather.upY, weather.upZ).normalize();
        const side = new Vector3().crossVectors(
          radial,
          new Vector3(weather.windX, weather.windY, weather.windZ),
        );
        if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
        else side.normalize();
        const seed = Math.floor(time / 6.5);
        for (let i = 0; i < 8; i++) {
          const t = i / 7;
          const jag = (hashUnit(seed * 8 + i) - 0.5) * 90;
          const point = radial
            .clone()
            .multiplyScalar(220 + t * 640)
            .addScaledVector(side, jag);
          boltPositions[i * 3] = point.x;
          boltPositions[i * 3 + 1] = point.y;
          boltPositions[i * 3 + 2] = point.z;
        }
        boltAttr.needsUpdate = true;
        boltMaterial.opacity = Math.min(1, pulse * 1.4);
      }
      const alpha = flashMaterial.uniforms.uAlpha;
      if (alpha) alpha.value = pulse * 0.28;
      if (flash.visible) {
        if (flashParent !== state.camera) {
          flashParent?.remove(flash);
          state.camera.add(flash);
          flashParent = state.camera;
        }
        flash.position.set(0, 0, -0.3);
      }
    },
    dispose(): void {
      particles.removeFromParent();
      grass.removeFromParent();
      bolt.removeFromParent();
      flashParent?.remove(flash);
      particleGeometry.dispose();
      particleMaterial.dispose();
      grassGeometry.dispose();
      grassMaterial.dispose();
      boltGeometry.dispose();
      boltMaterial.dispose();
      flash.geometry.dispose();
      flashMaterial.dispose();
    },
  };
}
