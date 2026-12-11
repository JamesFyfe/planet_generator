import {
  Color,
  DoubleSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicMaterial,
  NoToneMapping,
  OrthographicCamera,
  RGBAFormat,
  Scene,
  SRGBColorSpace,
  UnsignedByteType,
  WebGLRenderTarget,
  type BufferGeometry,
  type Texture,
  type WebGLRenderer,
} from "three";

export interface ImpostorFrame {
  cardWidth: number;
  cardHeight: number;
  texW: number;
  texH: number;
}

export interface Impostor {
  texture: Texture;
  target: WebGLRenderTarget;
  cardWidth: number;
  cardHeight: number;
}

/** Power of two in [32, 256]. */
export function potSize(value: number): number {
  const snapped = 2 ** Math.round(Math.log2(Math.max(value, 32)));
  return Math.min(256, Math.max(32, snapped));
}

/**
 * Card size and texture size for one model.
 * The card starts at the model's padded bounds, then grows so its aspect
 * matches the power-of-two texture. A mismatch would stretch the bake.
 */
export function impostorFrame(width: number, height: number): ImpostorFrame {
  let cardWidth = Math.max(width, 0.05) * 1.08;
  let cardHeight = Math.max(height, 0.05) * 1.06;
  const longEdge = height >= 3 ? 256 : 128;
  const aspect = cardWidth / cardHeight;
  const texW = aspect >= 1 ? longEdge : potSize(longEdge * aspect);
  const texH = aspect >= 1 ? potSize(longEdge / aspect) : longEdge;
  const texAspect = texW / texH;
  if (texAspect > cardWidth / cardHeight) cardWidth = cardHeight * texAspect;
  else cardHeight = cardWidth / texAspect;
  return { cardWidth, cardHeight, texW, texH };
}

/**
 * Unlit albedo of the model, photographed along local +Z.
 * The world shader lights the card afterwards, so the bake does not freeze
 * the sun into the texture.
 */
export function bakeImpostor(
  renderer: WebGLRenderer,
  geometry: BufferGeometry,
  frame: ImpostorFrame,
): Impostor {
  const { cardWidth, cardHeight, texW, texH } = frame;
  const target = new WebGLRenderTarget(texW, texH, {
    format: RGBAFormat,
    type: UnsignedByteType,
    depthBuffer: true,
    generateMipmaps: true,
  });
  target.texture.colorSpace = SRGBColorSpace;
  target.texture.minFilter = LinearMipmapLinearFilter;
  target.texture.magFilter = LinearFilter;
  target.texture.generateMipmaps = true;

  const material = new MeshBasicMaterial({ vertexColors: true, side: DoubleSide });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  const scene = new Scene();
  scene.add(mesh);
  const span = Math.max(cardWidth, cardHeight);
  const camera = new OrthographicCamera(
    -cardWidth / 2,
    cardWidth / 2,
    cardHeight,
    0,
    0.01,
    span * 4,
  );
  camera.position.set(0, cardHeight / 2, span);
  camera.lookAt(0, cardHeight / 2, 0);
  camera.updateProjectionMatrix();

  const previousTarget = renderer.getRenderTarget();
  const previousColor = new Color();
  renderer.getClearColor(previousColor);
  const previousAlpha = renderer.getClearAlpha();
  const previousTone = renderer.toneMapping;
  const previousExposure = renderer.toneMappingExposure;

  try {
    renderer.toneMapping = NoToneMapping;
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(scene, camera);
    target.texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  } finally {
    renderer.setRenderTarget(previousTarget);
    renderer.setClearColor(previousColor, previousAlpha);
    renderer.toneMapping = previousTone;
    renderer.toneMappingExposure = previousExposure;
    material.dispose();
  }
  return { texture: target.texture, target, cardWidth, cardHeight };
}
