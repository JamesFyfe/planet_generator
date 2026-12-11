import {
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  LinearSRGBColorSpace,
  MeshStandardMaterial,
  NearestFilter,
  RepeatWrapping,
  Vector3,
  type IUniform,
} from "three";

/**
 * Numbers shared with `terrainColor` in the engine. The renderer may import
 * engine types only, so the shader repeats the palette instead of calling it.
 * Slope rock window is 0.28–0.72 rad. Shore width is
 * max(min(radius * 0.005, amplitude * 0.08), 1).
 */
const FRAGMENT_HOOKS = /* glsl */ `
uniform float uAmplitude;
uniform float uRadius;
uniform vec3 uSunDirection;
uniform float uAtmosphereDensity;
uniform sampler2D uTriplanarMap;
uniform sampler2D uDetailMap;
uniform float uSurfaceDetail;
uniform sampler2D uBiomePalette;
uniform sampler2D uMaterialPalette;
uniform float uBiomeCount;
uniform float uMaterialCount;
uniform float uWetness;
uniform float uSnowCover;
uniform float uScatterRadius;
uniform float uCanopyStrength;
varying float vCanopy;
varying float vSeaHeight;
varying float vSlope;
varying float vBiomeId;
varying float vBiomeSecondary;
varying float vBiomeWeight;
varying float vMaterialId;
varying float vRiverMask;
varying vec3 vWorldPos;
varying vec3 vEyePos;
varying vec3 vGrainPos;
varying vec3 vSaltPos;
varying vec3 vWorldNormal;

vec3 paletteLookup(sampler2D tex, float count, float id) {
  float u = (floor(id + 0.5) + 0.5) / max(count, 1.0);
  return texture2D(tex, vec2(u, 0.5)).rgb;
}

float materialGlow(float id) {
  float u = (floor(id + 0.5) + 0.5) / max(uMaterialCount, 1.0);
  return texture2D(uMaterialPalette, vec2(u, 0.5)).a;
}

vec3 sampleTriplanar(sampler2D tex, vec3 pos, vec3 normal, float tilesPerMeter) {
  vec3 blend = abs(normal);
  blend = pow(max(blend, vec3(0.0001)), vec3(4.0));
  blend /= blend.x + blend.y + blend.z;
  vec3 xColor = texture2D(tex, pos.yz * tilesPerMeter).rgb;
  vec3 yColor = texture2D(tex, pos.xz * tilesPerMeter).rgb;
  vec3 zColor = texture2D(tex, pos.xy * tilesPerMeter).rgb;
  return xColor * blend.x + yColor * blend.y + zColor * blend.z;
}

float detailFade() {
  // The high-frequency grain aliases from orbit. It is only allowed near the camera.
  return (1.0 - smoothstep(26.0, 155.0, length(vEyePos))) * uSurfaceDetail;
}

float detailFrequency() {
  if (abs(vMaterialId - 6.0) < 0.5) return 1.7;
  if (abs(vMaterialId - 7.0) < 0.5) return 2.1;
  if (abs(vMaterialId - 8.0) < 0.5) return 0.32;
  if (vSlope > 0.6) return 0.5;
  if (abs(vBiomeId - 7.0) < 0.5) return 1.45;
  if (abs(vBiomeId - 2.0) < 0.5) return 0.7;
  if (abs(vBiomeId - 5.0) < 0.5) return 1.25;
  if (abs(vBiomeId - 6.0) < 0.5) return 1.05;
  return 0.9;
}

float detailHeight(vec3 pos, float freq) {
  vec3 sampleColor = sampleTriplanar(uDetailMap, pos, vWorldNormal, freq);
  float rock = step(0.55, vSlope);
  return mix(sampleColor.r, sampleColor.g, rock);
}

float saltCracks(vec3 p) {
  // Two skewed grids so the joints are not cube-aligned. fwidth fades the
  // lines once a cell is smaller than a pixel, which keeps the orbit view flat.
  float px = max(length(fwidth(p)), 0.001);
  vec3 fine = fract(p / 13.0);
  vec3 mid = fract(vec3(p.y + p.z, p.z - p.x, p.x + p.y) / 29.0);
  float edge = min(min(min(fine.x, fine.y), fine.z), min(min(mid.x, mid.y), mid.z));
  edge = min(edge, min(min(1.0 - fine.x, 1.0 - fine.y), 1.0 - fine.z));
  float w = max(px * 0.7, 0.12);
  return smoothstep(0.0, w, edge);
}

vec3 stratumBands(float seaHeight) {
  // 64 m beds. Keep this in step with stratumColor in the engine debug channels.
  // Material index 5 is MATERIAL_STRATIFIED.
  float t = fract(max(seaHeight, 0.0) / 64.0);
  vec3 shale = vec3(0.40, 0.18, 0.13);
  vec3 sand = vec3(0.86, 0.64, 0.38);
  vec3 rust = vec3(0.64, 0.34, 0.18);
  vec3 lime = vec3(0.78, 0.73, 0.60);
  float bed = fract(t * 4.0);
  float f = smoothstep(0.55, 0.95, bed);
  if (t < 0.25) return mix(sand, rust, f);
  if (t < 0.50) return mix(rust, lime, f);
  if (t < 0.75) return mix(lime, shale, f);
  return mix(shale, sand, f);
}

float biomeCanopy(float id) {
  if (abs(id - 3.0) < 0.5 || abs(id - 4.0) < 0.5 || abs(id - 8.0) < 0.5) return 0.9;
  if (abs(id - 10.0) < 0.5) return 0.55;
  if (abs(id - 5.0) < 0.5) return 0.48;
  if (abs(id - 2.0) < 0.5) return 0.32;
  if (abs(id - 6.0) < 0.5) return 0.22;
  return 0.0;
}

vec3 terrainAlbedo(float seaHeight, float slopeAngle, vec3 grainPos, vec3 saltPos, vec3 worldNormal) {
  vec3 color;
  if (seaHeight < 0.0) {
    float depth = clamp(-seaHeight / max(uAmplitude, 1.0), 0.0, 1.0);
    color = mix(vec3(0.16, 0.48, 0.62), vec3(0.03, 0.12, 0.28), depth);
  } else {
    vec3 biome = mix(
      paletteLookup(uBiomePalette, uBiomeCount, vBiomeSecondary),
      paletteLookup(uBiomePalette, uBiomeCount, vBiomeId),
      clamp(vBiomeWeight, 0.0, 1.0)
    );
    float glow = materialGlow(vMaterialId);
    // The relief bound includes the ocean basin, so a plateau is a small
    // fraction of it. Frost only the crests; biomes paint the real snow.
    float altitude = smoothstep(0.62, 0.96, clamp(seaHeight / max(uAmplitude, 1.0), 0.0, 1.0));
    if (abs(vMaterialId - 5.0) < 0.5) {
      vec3 bands = stratumBands(seaHeight);
      color = mix(biome, bands, 0.9);
      color *= mix(1.0, 0.84, smoothstep(0.28, 0.72, slopeAngle));
      color = mix(color, vec3(0.93, 0.95, 0.97), altitude * 0.22);
    } else if (abs(vMaterialId - 6.0) < 0.5) {
      // Sand stays sand on a slip face. The slope-rock gray would paint the dunes as bedrock.
      vec3 sand = paletteLookup(uMaterialPalette, uMaterialCount, vMaterialId);
      color = mix(biome, sand, 0.86);
      color = mix(color, color * vec3(0.9, 0.86, 0.76), smoothstep(0.34, 0.7, slopeAngle));
    } else if (abs(vMaterialId - 7.0) < 0.5) {
      vec3 salt = paletteLookup(uMaterialPalette, uMaterialCount, vMaterialId);
      color = mix(biome, salt, 0.94);
      color *= mix(0.7, 1.0, saltCracks(saltPos));
    } else if (abs(vMaterialId - 8.0) < 0.5) {
      vec3 ice = vec3(0.78, 0.90, 0.97);
      color = mix(biome, ice, 0.9);
      color = mix(color, vec3(0.94, 0.98, 1.0), 0.28);
    } else {
      vec3 rock = paletteLookup(uMaterialPalette, uMaterialCount, vMaterialId);
      color = mix(biome, rock, 0.28);
      color = mix(color, vec3(0.45, 0.40, 0.36), smoothstep(0.28, 0.72, slopeAngle));
      // Fresh lava stays hot on a summit. Other materials keep the snow line.
      color = mix(color, vec3(0.93, 0.95, 0.97), altitude * 0.45 * (1.0 - glow));
      color = mix(color, vec3(0.78, 0.16, 0.03), glow * 0.86);
    }
    vec3 river = vec3(0.07, 0.28, 0.42);
    color = mix(color, river, clamp(vRiverMask, 0.0, 1.0) * 0.72);
  }
  vec3 grain = sampleTriplanar(uTriplanarMap, grainPos, worldNormal, 1.0 / 90.0);
  vec3 macro = sampleTriplanar(uTriplanarMap, grainPos, worldNormal, 1.0 / 4500.0);
  vec3 tex = macro * 0.65 + grain * 0.35;
  color *= mix(vec3(1.0), tex * 2.0, 0.35);
  float fade = detailFade();
  if (fade > 0.02) {
    float freq = detailFrequency();
    float fine = detailHeight(grainPos, freq);
    float detailPatch = detailHeight(grainPos, freq * 0.27);
    vec3 tint = vec3(1.0);
    if (abs(vBiomeId - 7.0) < 0.5) tint = vec3(1.08, 0.94, 0.78);
    else if (abs(vBiomeId - 2.0) < 0.5) tint = vec3(0.9, 0.94, 0.9);
    else if (abs(vBiomeId - 5.0) < 0.5 || abs(vBiomeId - 6.0) < 0.5) tint = vec3(1.02, 1.05, 0.78);
    else if (vBiomeId > 2.5 && vBiomeId < 5.5 || abs(vBiomeId - 8.0) < 0.5) tint = vec3(0.86, 1.02, 0.8);
    color *= mix(1.0, 0.78 + fine * 0.46, fade);
    color = mix(color, color * tint, fade * 0.4 * detailPatch);
  }
  if (seaHeight >= 0.0 && uCanopyStrength > 0.001) {
    float primary = biomeCanopy(vBiomeId);
    float secondary = biomeCanopy(vBiomeSecondary);
    float cover = mix(secondary, primary, clamp(vBiomeWeight, 0.0, 1.0));
    float edge = min(max(uScatterRadius, 1.0), 1100.0);
    float farCover = smoothstep(edge * 0.42, edge * 0.9, length(vEyePos));
    float canopy = max(vCanopy, farCover) * uCanopyStrength * cover;
    canopy *= 1.0 - smoothstep(0.42, 0.82, slopeAngle);
    canopy *= 1.0 - clamp(vRiverMask, 0.0, 1.0);
    vec3 shade = vec3(0.015, 0.09, 0.035);
    if (abs(vBiomeId - 6.0) < 0.5) shade = vec3(0.20, 0.22, 0.08);
    else if (abs(vBiomeId - 2.0) < 0.5) shade = vec3(0.15, 0.20, 0.13);
    color = mix(color, shade, canopy);
  }
  float ground = smoothstep(-1.0, 8.0, seaHeight);
  float wet = uWetness * ground * (1.0 - smoothstep(0.5, 0.85, slopeAngle));
  color = mix(color, color * vec3(0.42, 0.52, 0.58), wet * 0.75);
  color = mix(color, vec3(0.75, 0.84, 0.9), wet * 0.16);
  float snowCover = uSnowCover * ground * (1.0 - smoothstep(0.42, 0.82, slopeAngle));
  snowCover *= 1.0 - materialGlow(vMaterialId);
  color = mix(color, vec3(0.94, 0.97, 0.99), snowCover * 0.9);
  return color;
}
`;

export interface TerrainReliefUniforms {
  uAmplitude: IUniform<number>;
  uRadius: IUniform<number>;
  /** Unit vector from the planet center toward the sun. */
  uSunDirection: IUniform<Vector3>;
  /** 0 is airless. Day-side sky fill scales with this. */
  uAtmosphereDensity: IUniform<number>;
  /** Planet-centered camera, meters. Added back for the lighting direction. */
  uCameraWorld: IUniform<Vector3>;
  /**
   * Camera modulo 4500 m. The grain tile is 90 m and the macro tile is 4500 m,
   * so this phase matches both without adding a 50 km coordinate in float32.
   */
  uGrainCamera: IUniform<Vector3>;
  /** Camera modulo 377 m, the common period of the 13 m and 29 m salt grids. */
  uSaltCamera: IUniform<Vector3>;
  uTriplanarMap: IUniform<DataTexture>;
  uDetailMap: IUniform<DataTexture>;
  /** 0 leaves the close-range normal and albedo at the orbit grain. */
  uSurfaceDetail: IUniform<number>;
  uBiomePalette: IUniform<DataTexture>;
  uMaterialPalette: IUniform<DataTexture>;
  uBiomeCount: IUniform<number>;
  uMaterialCount: IUniform<number>;
  /** 0–1 rain darkening for the ground under the camera. */
  uWetness: IUniform<number>;
  /** 0–1 snow tint for the ground under the camera. */
  uSnowCover: IUniform<number>;
  /** Meters. Vegetated ground darkens past the distance where instances draw. */
  uScatterRadius: IUniform<number>;
  /** 0 leaves coarse and distant forest at the bare biome color. */
  uCanopyStrength: IUniform<number>;
}

export interface TerrainPalettes {
  biomeRgba: Uint8Array;
  biomeCount: number;
  materialRgba: Uint8Array;
  materialCount: number;
}

export interface TerrainShaderSource {
  vertexShader: string;
  fragmentShader: string;
  uniforms: Record<string, IUniform>;
}

function mustReplace(source: string, needle: string, replacement: string, label: string): string {
  if (!source.includes(needle)) {
    throw new Error(`terrain shader is missing ${label}`);
  }
  return source.replace(needle, replacement);
}

/**
 * Patches the standard material so slope and sea height drive the albedo,
 * then multiplies a triplanar placeholder.
 * Chunk vertices are camera-relative meters, which keeps the mesh matrix small.
 * `uCameraWorld` restores the planet-centered direction used for daylight.
 * Grain and salt use a camera phase wrapped in float64: adding the full
 * camera in float32 steps by centimeters once the planet radius is large.
 */
export function applyTerrainShader(
  shader: TerrainShaderSource,
  uniforms: TerrainReliefUniforms,
): void {
  shader.uniforms.uAmplitude = uniforms.uAmplitude;
  shader.uniforms.uRadius = uniforms.uRadius;
  shader.uniforms.uSunDirection = uniforms.uSunDirection;
  shader.uniforms.uAtmosphereDensity = uniforms.uAtmosphereDensity;
  shader.uniforms.uCameraWorld = uniforms.uCameraWorld;
  shader.uniforms.uGrainCamera = uniforms.uGrainCamera;
  shader.uniforms.uSaltCamera = uniforms.uSaltCamera;
  shader.uniforms.uTriplanarMap = uniforms.uTriplanarMap;
  shader.uniforms.uDetailMap = uniforms.uDetailMap;
  shader.uniforms.uSurfaceDetail = uniforms.uSurfaceDetail;
  shader.uniforms.uBiomePalette = uniforms.uBiomePalette;
  shader.uniforms.uMaterialPalette = uniforms.uMaterialPalette;
  shader.uniforms.uBiomeCount = uniforms.uBiomeCount;
  shader.uniforms.uMaterialCount = uniforms.uMaterialCount;
  shader.uniforms.uWetness = uniforms.uWetness;
  shader.uniforms.uSnowCover = uniforms.uSnowCover;
  shader.uniforms.uScatterRadius = uniforms.uScatterRadius;
  shader.uniforms.uCanopyStrength = uniforms.uCanopyStrength;

  shader.vertexShader = mustReplace(
    shader.vertexShader,
    "varying vec3 vViewPosition;",
    `uniform vec3 uCameraWorld;
uniform vec3 uGrainCamera;
uniform vec3 uSaltCamera;
attribute float seaHeight;
attribute float slope;
attribute float biomeId;
attribute float biomeSecondary;
attribute float biomeWeight;
attribute float materialId;
attribute float riverMask;
attribute float canopy;
varying float vSeaHeight;
varying float vSlope;
varying float vBiomeId;
varying float vBiomeSecondary;
varying float vBiomeWeight;
varying float vMaterialId;
varying float vRiverMask;
varying float vCanopy;
varying vec3 vWorldPos;
varying vec3 vEyePos;
varying vec3 vGrainPos;
varying vec3 vSaltPos;
varying vec3 vWorldNormal;
varying vec3 vViewPosition;`,
    "vertex view position",
  );
  shader.vertexShader = mustReplace(
    shader.vertexShader,
    "#include <begin_vertex>",
    `#include <begin_vertex>
vSeaHeight = seaHeight;
vSlope = slope;
vBiomeId = biomeId;
vBiomeSecondary = biomeSecondary;
vBiomeWeight = biomeWeight;
vMaterialId = materialId;
vRiverMask = riverMask;
vCanopy = canopy;
vec3 eye = (modelMatrix * vec4(transformed, 1.0)).xyz;
vWorldPos = eye + uCameraWorld;
vEyePos = eye;
vGrainPos = eye + uGrainCamera;
vSaltPos = eye + uSaltCamera;
vWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
    "begin_vertex",
  );

  shader.fragmentShader = mustReplace(
    shader.fragmentShader,
    "varying vec3 vViewPosition;",
    `${FRAGMENT_HOOKS}
varying vec3 vViewPosition;`,
    "fragment view position",
  );
  shader.fragmentShader = mustReplace(
    shader.fragmentShader,
    "#include <color_fragment>",
    `#include <color_fragment>
diffuseColor.rgb = terrainAlbedo(vSeaHeight, vSlope, vGrainPos, vSaltPos, normalize(vWorldNormal));`,
    "color_fragment",
  );
  shader.fragmentShader = mustReplace(
    shader.fragmentShader,
    "#include <roughnessmap_fragment>",
    `#include <roughnessmap_fragment>
roughnessFactor = mix(0.9, 0.72, smoothstep(0.28, 0.72, vSlope));
roughnessFactor = mix(roughnessFactor, 0.38, materialGlow(vMaterialId));
roughnessFactor = mix(roughnessFactor, 0.8, step(5.5, vMaterialId) * (1.0 - step(6.5, vMaterialId)));
roughnessFactor = mix(roughnessFactor, 0.4, step(6.5, vMaterialId) * (1.0 - step(7.5, vMaterialId)));
roughnessFactor = mix(roughnessFactor, 0.14, step(7.5, vMaterialId) * (1.0 - step(8.5, vMaterialId)));
roughnessFactor = mix(roughnessFactor, 0.2, clamp(vRiverMask, 0.0, 1.0));
roughnessFactor = mix(roughnessFactor, 0.16, uWetness * step(0.0, vSeaHeight));
roughnessFactor = mix(roughnessFactor, 0.48, uSnowCover * step(0.0, vSeaHeight));`,
    "roughnessmap_fragment",
  );
  // `irradiance` is declared by lights_fragment_begin for the standard
  // material. Adding here, before the indirect BRDF runs, lights a slope by
  // whether that point is on the day side. A normal facing away from the sun
  // still sees the bright sky, so a hill does not go black.
  shader.fragmentShader = mustReplace(
    shader.fragmentShader,
    "#include <emissivemap_fragment>",
    `#include <emissivemap_fragment>
totalEmissiveRadiance += vec3(1.15, 0.32, 0.04) * materialGlow(vMaterialId);`,
    "emissivemap_fragment",
  );
  shader.fragmentShader = mustReplace(
    shader.fragmentShader,
    "#include <lights_fragment_begin>",
    `#include <lights_fragment_begin>
#if defined( RE_IndirectDiffuse )
{
  float sunUp = dot(normalize(vWorldPos), normalize(uSunDirection));
  float day = smoothstep(-0.12, 0.42, sunUp);
  float air = clamp(uAtmosphereDensity, 0.0, 1.5);
  irradiance += vec3(0.62, 0.70, 0.82) * day * min(air, 1.0);
  irradiance += vec3(0.045, 0.05, 0.06);
}
#endif`,
    "lights_fragment_begin",
  );
  shader.fragmentShader = mustReplace(
    shader.fragmentShader,
    "#include <normal_fragment_begin>",
    `#include <normal_fragment_begin>
{
  float fade = detailFade();
  if (fade > 0.02) {
    float freq = detailFrequency();
    float h = detailHeight(vGrainPos, freq);
    float hx = detailHeight(vGrainPos + vec3(0.42, 0.0, 0.0), freq);
    float hy = detailHeight(vGrainPos + vec3(0.0, 0.42, 0.0), freq);
    float hz = detailHeight(vGrainPos + vec3(0.0, 0.0, 0.42), freq);
    vec3 grad = vec3(h - hx, h - hy, h - hz);
    vec3 worldN = normalize(vWorldNormal + grad * fade * 3.2);
    normal = normalize(mat3(viewMatrix) * worldN);
  }
}`,
    "normal_fragment_begin",
  );
}

const cameraByMaterial = new WeakMap<MeshStandardMaterial, Vector3>();

/** Planet-centered camera written into the shared terrain material, meters. */
export function terrainCameraWorld(material: MeshStandardMaterial): Vector3 | undefined {
  return cameraByMaterial.get(material);
}

function placeholderByte(x: number, y: number): number {
  let n = (x * 374761393 + y * 668265263) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  const fine = (n ^ (n >>> 16)) & 255;
  let c = ((x >> 3) * 374761393 + (y >> 3) * 668265263) | 0;
  c = Math.imul(c ^ (c >>> 13), 1274126177);
  const coarse = (c ^ (c >>> 16)) & 255;
  const mixed = (fine * 0.35 + coarse * 0.65) / 255;
  return Math.round((0.35 + mixed * 0.3) * 255);
}

function detailHash(x: number, y: number): number {
  let n = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function detailNoise(x: number, y: number, period: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = x - x0;
  const ty = y - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const wrap = (value: number) => ((value % period) + period) % period;
  const sample = (ix: number, iy: number) => detailHash(wrap(ix), wrap(iy));
  const a = sample(x0, y0);
  const b = sample(x0 + 1, y0);
  const c = sample(x0, y0 + 1);
  const d = sample(x0 + 1, y0 + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

/** Tileable height. Red is soft soil, green is a sharper rock grain. */
export function createDetailTexture(): DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = (x / size) * 8;
      const v = (y / size) * 8;
      let soft = 0;
      let sharp = 0;
      let amplitude = 1;
      let frequency = 1;
      let total = 0;
      for (let octave = 0; octave < 4; octave += 1) {
        const period = 8 * frequency;
        const n = detailNoise(u * frequency, v * frequency, period);
        soft += n * amplitude;
        sharp += Math.abs(n * 2 - 1) * amplitude;
        total += amplitude;
        amplitude *= 0.5;
        frequency *= 2;
      }
      const offset = (y * size + x) * 4;
      data[offset] = Math.round((soft / total) * 255);
      data[offset + 1] = Math.round((1 - sharp / total) * 255);
      data[offset + 2] = data[offset] ?? 0;
      data[offset + 3] = 255;
    }
  }
  const texture = new DataTexture(data, size, size);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = LinearSRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/** Repeatable gray grain. Centered near 0.5 so the shader can scale it around white. */
export function createPlaceholderTexture(): DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const value = placeholderByte(x, y);
      const offset = (y * size + x) * 4;
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
      data[offset + 3] = 255;
    }
  }
  const texture = new DataTexture(data, size, size);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

function paletteTexture(rgba: Uint8Array, count: number): DataTexture {
  const width = Math.max(1, count);
  const bytes = rgba.length >= width * 4 ? rgba : new Uint8Array(width * 4).fill(180);
  const texture = new DataTexture(bytes, width, 1);
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.magFilter = NearestFilter;
  texture.minFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = LinearSRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export function createTerrainMaterial(palettes?: TerrainPalettes): {
  material: MeshStandardMaterial;
  uniforms: TerrainReliefUniforms;
  texture: DataTexture;
  detailTexture: DataTexture;
  biomeTexture: DataTexture;
  materialTexture: DataTexture;
} {
  const texture = createPlaceholderTexture();
  const detailTexture = createDetailTexture();
  const biomeTexture = paletteTexture(
    palettes?.biomeRgba ?? new Uint8Array(4),
    palettes?.biomeCount ?? 1,
  );
  const materialTexture = paletteTexture(
    palettes?.materialRgba ?? new Uint8Array(4),
    palettes?.materialCount ?? 1,
  );
  const uniforms: TerrainReliefUniforms = {
    uAmplitude: { value: 4_000 },
    uRadius: { value: 50_000 },
    uSunDirection: { value: new Vector3(1, 0, 0) },
    uAtmosphereDensity: { value: 1 },
    uCameraWorld: { value: new Vector3() },
    uGrainCamera: { value: new Vector3() },
    uSaltCamera: { value: new Vector3() },
    uTriplanarMap: { value: texture },
    uDetailMap: { value: detailTexture },
    uSurfaceDetail: { value: 0.75 },
    uBiomePalette: { value: biomeTexture },
    uMaterialPalette: { value: materialTexture },
    uBiomeCount: { value: palettes?.biomeCount ?? 1 },
    uMaterialCount: { value: palettes?.materialCount ?? 1 },
    uWetness: { value: 0 },
    uSnowCover: { value: 0 },
    uScatterRadius: { value: 1_600 },
    uCanopyStrength: { value: 1 },
  };
  const material = new MeshStandardMaterial({
    roughness: 0.9,
    metalness: 0,
    vertexColors: false,
  });
  material.customProgramCacheKey = () => "planet-terrain-biome-triplanar-v11";
  cameraByMaterial.set(material, uniforms.uCameraWorld.value);
  material.onBeforeCompile = (shader) => {
    applyTerrainShader(shader, uniforms);
  };
  return { material, uniforms, texture, detailTexture, biomeTexture, materialTexture };
}
