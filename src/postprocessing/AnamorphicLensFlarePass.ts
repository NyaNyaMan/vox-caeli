import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import type { LensFlareMode } from '../types/tuning';

interface FlarePreset {
  threshold: number;
  streakSpan: number;
  streakIntensity: number;
  ghostIntensity: number;
}

const FLARE_PRESETS: Record<Exclude<LensFlareMode, 'off'>, FlarePreset> = {
  subtle: {
    threshold: 0.30,
    streakSpan: 1.05,
    streakIntensity: 0.28,
    ghostIntensity: 0.14,
  },
  cinematic: {
    threshold: 0.21,
    streakSpan: 1.45,
    streakIntensity: 0.56,
    ghostIntensity: 0.32,
  },
};

const MAX_FRAME_DT = 0.033;
const TEMPORAL_ATTACK_TAU = 0.12;
const TEMPORAL_RELEASE_TAU = 0.35;
const CHOIR_GHOST_TAU = 0.28;
const STREAK_SPREADS = [1.0, 2.0, 4.0, 8.0, 14.0, 22.0] as const;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

const COMMON_VERT = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// Peak-preserving 9-tap soft filter: dilutes isolated foreground dots into black space
// while preserving true HDR energy of dense horizon wave clusters & aurora cores
const DOWNSAMPLE_FRAG = /* glsl */ `
uniform sampler2D tInput;
uniform vec2 uTexelSize;

varying vec2 vUv;

void main() {
  vec2 d = uTexelSize;
  vec3 s0 = max(texture2D(tInput, vUv).rgb, vec3(0.0));
  vec3 s1 = max(texture2D(tInput, vUv + vec2(-0.5, -0.5) * d).rgb, vec3(0.0));
  vec3 s2 = max(texture2D(tInput, vUv + vec2( 0.5, -0.5) * d).rgb, vec3(0.0));
  vec3 s3 = max(texture2D(tInput, vUv + vec2(-0.5,  0.5) * d).rgb, vec3(0.0));
  vec3 s4 = max(texture2D(tInput, vUv + vec2( 0.5,  0.5) * d).rgb, vec3(0.0));
  vec3 s5 = max(texture2D(tInput, vUv + vec2(-1.0,  0.0) * d).rgb, vec3(0.0));
  vec3 s6 = max(texture2D(tInput, vUv + vec2( 1.0,  0.0) * d).rgb, vec3(0.0));
  vec3 s7 = max(texture2D(tInput, vUv + vec2( 0.0, -1.0) * d).rgb, vec3(0.0));
  vec3 s8 = max(texture2D(tInput, vUv + vec2( 0.0,  1.0) * d).rgb, vec3(0.0));

  vec3 avgCol = s0 * 0.25 + (s1 + s2 + s3 + s4) * 0.125 + (s5 + s6 + s7 + s8) * 0.0625;
  vec3 maxCol = max(max(max(s0, s1), max(s2, s3)), max(max(s4, s5), max(max(s6, s7), s8)));
  gl_FragColor = vec4(mix(avgCol, maxCol, 0.45), 1.0);
}
`;

// Peak-preserving 1/4 -> 1/8 downsample + calibrated smooth soft-knee extract (keeps bottom 25% quiet)
const EXTRACT_FRAG = /* glsl */ `
uniform sampler2D tInput;
uniform vec2 uTexelSize;
uniform float uThreshold;

varying vec2 vUv;

void main() {
  vec2 d = uTexelSize;
  vec3 s0 = max(texture2D(tInput, vUv).rgb, vec3(0.0));
  vec3 s1 = max(texture2D(tInput, vUv + vec2(-0.5, -0.5) * d).rgb, vec3(0.0));
  vec3 s2 = max(texture2D(tInput, vUv + vec2( 0.5, -0.5) * d).rgb, vec3(0.0));
  vec3 s3 = max(texture2D(tInput, vUv + vec2(-0.5,  0.5) * d).rgb, vec3(0.0));
  vec3 s4 = max(texture2D(tInput, vUv + vec2( 0.5,  0.5) * d).rgb, vec3(0.0));
  vec3 s5 = max(texture2D(tInput, vUv + vec2(-1.0,  0.0) * d).rgb, vec3(0.0));
  vec3 s6 = max(texture2D(tInput, vUv + vec2( 1.0,  0.0) * d).rgb, vec3(0.0));
  vec3 s7 = max(texture2D(tInput, vUv + vec2( 0.0, -1.0) * d).rgb, vec3(0.0));
  vec3 s8 = max(texture2D(tInput, vUv + vec2( 0.0,  1.0) * d).rgb, vec3(0.0));

  vec3 avgCol = s0 * 0.25 + (s1 + s2 + s3 + s4) * 0.125 + (s5 + s6 + s7 + s8) * 0.0625;
  vec3 maxCol = max(max(max(s0, s1), max(s2, s3)), max(max(s4, s5), max(max(s6, s7), s8)));
  vec3 c = mix(avgCol, maxCol, 0.45);

  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float maxC = max(c.r, max(c.g, c.b));
  float energy = mix(luma, maxC, 0.42);

  // Smooth soft-knee curve matched to post-downsample dot-matrix luminance
  float knee = max(0.06, uThreshold * 0.55);
  float soft = clamp(energy - uThreshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee + 0.0001);
  float contrib = max(soft, energy - uThreshold) / max(energy, 0.0001);
  vec3 extracted = min(c * contrib, vec3(3.0));

  // Attenuate bottom 25% foreground grid & top 10% edge (preserve bright midground crests & aurora band)
  float bottomMask = smoothstep(0.05, 0.26, vUv.y);
  float topMask = 1.0 - smoothstep(0.88, 1.0, vUv.y) * 0.55;

  gl_FragColor = vec4(extracted * bottomMask * topMask, 1.0);
}
`;

// Calm asymmetric temporal inertia (attack ~0.12s, release ~0.35s)
const TEMPORAL_FRAG = /* glsl */ `
uniform sampler2D tCurrent;
uniform sampler2D tHistory;
uniform float uAttackAlpha;
uniform float uReleaseAlpha;
uniform float uFirstFrame;

varying vec2 vUv;

void main() {
  vec3 curr = max(texture2D(tCurrent, vUv).rgb, vec3(0.0));
  if (uFirstFrame > 0.5) {
    gl_FragColor = vec4(curr, 1.0);
    return;
  }
  vec3 prev = max(texture2D(tHistory, vUv).rgb, vec3(0.0));
  vec3 alpha = mix(vec3(uReleaseAlpha), vec3(uAttackAlpha), step(prev, curr));
  vec3 outCol = mix(prev, curr, alpha);
  outCol *= step(vec3(0.0005), outCol);
  gl_FragColor = vec4(outCol, 1.0);
}
`;

// Seamless 6-pass 1D horizontal Gaussian streak (locked horizontal streak pipeline)
const STREAK_FRAG = /* glsl */ `
uniform sampler2D tInput;
uniform vec2 uTexelSize;
uniform float uSpread;
uniform float uVerticalSoften;
uniform float uCoreLift;

varying vec2 vUv;

vec3 sampleThin(vec2 uv) {
  if (uVerticalSoften > 0.5) {
    float dy = uTexelSize.y * 0.35;
    return
      texture2D(tInput, uv).rgb * 0.80 +
      texture2D(tInput, uv + vec2(0.0, dy)).rgb * 0.10 +
      texture2D(tInput, uv - vec2(0.0, dy)).rgb * 0.10;
  }
  return texture2D(tInput, uv).rgb;
}

void main() {
  float dx = uTexelSize.x * uSpread;
  vec3 acc = sampleThin(vUv) * 0.227027;
  acc += (sampleThin(vUv + vec2(dx * 1.0, 0.0)) + sampleThin(vUv - vec2(dx * 1.0, 0.0))) * 0.194595;
  acc += (sampleThin(vUv + vec2(dx * 2.0, 0.0)) + sampleThin(vUv - vec2(dx * 2.0, 0.0))) * 0.121622;
  acc += (sampleThin(vUv + vec2(dx * 3.0, 0.0)) + sampleThin(vUv - vec2(dx * 3.0, 0.0))) * 0.054054;
  acc += (sampleThin(vUv + vec2(dx * 4.0, 0.0)) + sampleThin(vUv - vec2(dx * 4.0, 0.0))) * 0.016216;

  // Gentle native aurora hue -> cool icy-white core on final pass (zero rainbow split)
  if (uCoreLift > 0.001) {
    float luma = dot(acc, vec3(0.2126, 0.7152, 0.0722));
    vec3 icyWhite = vec3(luma * 0.96, luma * 1.0, luma * 1.06);
    acc = mix(acc, icyWhite, uCoreLift * smoothstep(0.03, 0.32, luma));
  }

  gl_FragColor = vec4(max(acc, vec3(0.0)), 1.0);
}
`;

// Black-preserving soft-shoulder composite with 3D-locked soft optical bokeh discs & thin rings
// (strictly bound to a fixed distant sky direction WORLD_LIGHT_DIR, zero wandering centroid)
const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D tBase;
uniform sampler2D tStreak;
uniform vec2 uLightUv;
uniform float uGhostVisibility;
uniform vec3 uGhostColor;
uniform float uAspect;
uniform float uStreakIntensity;
uniform float uGhostIntensity;
uniform float uSweepGain;

varying vec2 vUv;

// Ultra-soft feathered optical bokeh disc (no hard solid edges, no sharp hexagon corners)
float softBokehElement(vec2 uv, vec2 center, float radius, float aspect, float ringMix) {
  vec2 d = (uv - center) * vec2(aspect, 1.0);
  float r = length(d) / max(radius, 0.0001);
  if (r > 1.35) return 0.0;

  // Smooth Gaussian core glow
  float disc = exp(-r * r * 3.6) * (1.0 - smoothstep(0.55, 1.25, r));

  // Delicate wide-feathered optical thin ring (echoes coated cinema lens iris without hard geometry)
  float ringDist = (r - 0.68) / 0.24;
  float ring = exp(-ringDist * ringDist) * (1.0 - smoothstep(0.85, 1.28, r));

  return mix(disc, ring * 0.62 + disc * 0.42, ringMix);
}

void main() {
  vec4 base = texture2D(tBase, vUv);
  vec3 streak = max(texture2D(tStreak, vUv).rgb, vec3(0.0)) * uStreakIntensity;

  vec3 ghosts = vec3(0.0);
  float gv = uGhostVisibility * uGhostIntensity;
  if (gv > 0.0004) {
    vec2 axis = vec2(0.5) - uLightUv;

    // 3 strictly collinear ultra-soft bokeh orbs/thin rings along the rigid 3D sky light axis
    float g1 = softBokehElement(vUv, vec2(0.5) + axis * 0.55, 0.115, uAspect, 0.15);
    float g2 = softBokehElement(vUv, vec2(0.5) + axis * 1.25, 0.175, uAspect, 0.58);
    float g3 = softBokehElement(vUv, vec2(0.5) + axis * 1.95, 0.245, uAspect, 0.35);

    vec3 coolCoat = mix(uGhostColor, vec3(0.82, 0.95, 1.0), 0.42);
    vec3 warmCoat = mix(uGhostColor, vec3(0.95, 0.88, 1.0), 0.30);

    // Calm center protection so main composition stays spotless
    float centerFade = smoothstep(0.06, 0.26, length((vUv - 0.5) * vec2(uAspect, 1.0)));

    ghosts += (g1 * coolCoat * 0.46 + g2 * uGhostColor * 0.40 + g3 * warmCoat * 0.28) * centerFade;

    // Delicate opposing-flank optical edge veil as the 3D light approaches screen edges
    float offCenterX = clamp(abs(uLightUv.x - 0.5) * 1.8, 0.0, 1.0);
    float veilEdgeX = uLightUv.x < 0.5 ? 1.0 : 0.0;
    float flankDist = abs(vUv.x - veilEdgeX);
    float veil = exp(-flankDist * flankDist * 13.0) * offCenterX * 0.14;
    ghosts += coolCoat * veil;

    ghosts *= gv;
  }

  vec3 flare = (streak + ghosts) * uSweepGain;

  // Soft-shoulder roll-off preserves deep #02050D night blacks and prevents clipped haze
  vec3 finalRgb = base.rgb + flare / (vec3(1.0) + flare * 0.55);
  gl_FragColor = vec4(finalRgb, base.a);
}
`;

function createHdrTarget(w: number, h: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

/**
 * MGS5-inspired Anamorphic Lens Flare post-processing pass.
 * - Horizontal anamorphic streaks: peak-preserving 3-stage downsample + temporal inertia + 6-pass 1D blur.
 * - Optical ghosts: rigidly locked to a fixed 3D distant sky direction (WORLD_LIGHT_DIR) with
 *   forward-hemisphere anti-flip fade and smooth off-screen slide bounds [-0.35, 1.35].
 *
 * When mode === 'off', `this.enabled = false` bypasses all rendering with zero overhead.
 */
export class AnamorphicLensFlarePass extends Pass {
  private mode: LensFlareMode;
  private frameDt = 1 / 60;
  private camSweepSpeed = 0;
  private lightUvX = 0.5;
  private lightUvY = 0.58;
  private lightFacingFade = 0;
  private smoothChoirEnergy = 0;
  private readonly ghostColor = new THREE.Color(0.45, 0.92, 1.0);
  private resetHistory = true;
  private historyIndex = 0;

  private targetWidth: number;
  private targetHeight: number;
  private rtHalf: THREE.WebGLRenderTarget | null = null;
  private rtQuarter: THREE.WebGLRenderTarget | null = null;
  private rtEighth: THREE.WebGLRenderTarget | null = null;
  private rtHistory: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  private rtStreak: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;

  private readonly downsampleMat: THREE.ShaderMaterial;
  private readonly extractMat: THREE.ShaderMaterial;
  private readonly temporalMat: THREE.ShaderMaterial;
  private readonly streakMat: THREE.ShaderMaterial;
  private readonly compositeMat: THREE.ShaderMaterial;
  private readonly fsQuad: FullScreenQuad;

  constructor(width: number, height: number, initialMode: LensFlareMode) {
    super();
    this.needsSwap = true;
    this.mode = initialMode;
    this.enabled = initialMode !== 'off';

    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const w4 = Math.max(1, Math.floor(w / 4));
    const h4 = Math.max(1, Math.floor(h / 4));
    const w8 = Math.max(1, Math.floor(w / 8));
    const h8 = Math.max(1, Math.floor(h / 8));
    this.targetWidth = w;
    this.targetHeight = h;

    this.downsampleMat = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERT,
      fragmentShader: DOWNSAMPLE_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tInput: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / w, 1 / h) },
      },
    });

    this.extractMat = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERT,
      fragmentShader: EXTRACT_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tInput: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / w4, 1 / h4) },
        uThreshold: { value: FLARE_PRESETS.subtle.threshold },
      },
    });

    this.temporalMat = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERT,
      fragmentShader: TEMPORAL_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tCurrent: { value: null },
        tHistory: { value: null },
        uAttackAlpha: { value: 0.14 },
        uReleaseAlpha: { value: 0.05 },
        uFirstFrame: { value: 1 },
      },
    });

    this.streakMat = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERT,
      fragmentShader: STREAK_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tInput: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / w8, 1 / h8) },
        uSpread: { value: 1 },
        uVerticalSoften: { value: 0 },
        uCoreLift: { value: 0 },
      },
    });

    this.compositeMat = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERT,
      fragmentShader: COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tBase: { value: null },
        tStreak: { value: null },
        uLightUv: { value: new THREE.Vector2(0.5, 0.58) },
        uGhostVisibility: { value: 0 },
        uGhostColor: { value: this.ghostColor },
        uAspect: { value: w / h },
        uStreakIntensity: { value: FLARE_PRESETS.subtle.streakIntensity },
        uGhostIntensity: { value: FLARE_PRESETS.subtle.ghostIntensity },
        uSweepGain: { value: 1.0 },
      },
    });

    this.fsQuad = new FullScreenQuad(this.downsampleMat);

    if (this.enabled) {
      this.ensureTargets();
    }
  }

  private ensureTargets(): void {
    if (this.rtHalf !== null) {
      return;
    }
    const w = this.targetWidth;
    const h = this.targetHeight;
    const w2 = Math.max(1, Math.floor(w / 2));
    const h2 = Math.max(1, Math.floor(h / 2));
    const w4 = Math.max(1, Math.floor(w / 4));
    const h4 = Math.max(1, Math.floor(h / 4));
    const w8 = Math.max(1, Math.floor(w / 8));
    const h8 = Math.max(1, Math.floor(h / 8));

    this.rtHalf = createHdrTarget(w2, h2);
    this.rtQuarter = createHdrTarget(w4, h4);
    this.rtEighth = createHdrTarget(w8, h8);
    this.rtHistory = [createHdrTarget(w8, h8), createHdrTarget(w8, h8)];
    this.rtStreak = [createHdrTarget(w8, h8), createHdrTarget(w8, h8)];
    this.resetHistory = true;
    this.historyIndex = 0;
  }

  private releaseTargets(): void {
    if (this.rtHalf !== null) {
      this.rtHalf.dispose();
      this.rtHalf = null;
    }
    if (this.rtQuarter !== null) {
      this.rtQuarter.dispose();
      this.rtQuarter = null;
    }
    if (this.rtEighth !== null) {
      this.rtEighth.dispose();
      this.rtEighth = null;
    }
    if (this.rtHistory !== null) {
      this.rtHistory[0].dispose();
      this.rtHistory[1].dispose();
      this.rtHistory = null;
    }
    if (this.rtStreak !== null) {
      this.rtStreak[0].dispose();
      this.rtStreak[1].dispose();
      this.rtStreak = null;
    }
    this.downsampleMat.uniforms.tInput.value = null;
    this.extractMat.uniforms.tInput.value = null;
    this.temporalMat.uniforms.tCurrent.value = null;
    this.temporalMat.uniforms.tHistory.value = null;
    this.streakMat.uniforms.tInput.value = null;
    this.compositeMat.uniforms.tBase.value = null;
    this.compositeMat.uniforms.tStreak.value = null;
    this.resetHistory = true;
    this.historyIndex = 0;
  }

  resetTemporalHistory(): void {
    this.resetHistory = true;
  }

  setMode(mode: LensFlareMode): void {
    const wasOff = this.mode === 'off';
    this.mode = mode;
    if (mode === 'off') {
      this.enabled = false;
      this.releaseTargets();
      return;
    }
    this.enabled = true;
    this.ensureTargets();
    if (wasOff) {
      this.resetHistory = true;
    }
  }

  setFrameData(
    dt: number,
    camSweepSpeed: number,
    lightScreenUvX = 0.5,
    lightScreenUvY = 0.58,
    lightFacingFade = 0,
    choirSwell = 0,
    slopeColor?: THREE.Color,
    peakColor?: THREE.Color
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_FRAME_DT) : 1 / 60;
    this.frameDt = safeDt;
    this.camSweepSpeed =
      Number.isFinite(camSweepSpeed) && camSweepSpeed > 0
        ? Math.min(camSweepSpeed, 1.5)
        : 0;
    this.lightUvX = Number.isFinite(lightScreenUvX) ? lightScreenUvX : 0.5;
    this.lightUvY = Number.isFinite(lightScreenUvY) ? lightScreenUvY : 0.58;
    this.lightFacingFade = Number.isFinite(lightFacingFade)
      ? Math.max(0, Math.min(1, lightFacingFade))
      : 0;

    // Smooth choir breathing (tau = 0.28s) for calm ghost intensity & warm-gold tint shift
    const targetChoir = Number.isFinite(choirSwell)
      ? Math.max(0, Math.min(1.0, choirSwell))
      : 0;
    this.smoothChoirEnergy +=
      (targetChoir - this.smoothChoirEnergy) * (1 - Math.exp(-safeDt / CHOIR_GHOST_TAU));

    if (slopeColor && peakColor) {
      const warmMix = Math.min(0.42, this.smoothChoirEnergy * 0.36);
      this.ghostColor.copy(slopeColor).lerp(peakColor, warmMix);
      // Normalize peak gently so ghost stays luminous and never muddy
      const maxC = Math.max(this.ghostColor.r, this.ghostColor.g, this.ghostColor.b, 0.001);
      this.ghostColor.multiplyScalar(1 / maxC);
      this.ghostColor.r = this.ghostColor.r * 0.78 + 0.94 * 0.22;
      this.ghostColor.g = this.ghostColor.g * 0.78 + 0.98 * 0.22;
      this.ghostColor.b = this.ghostColor.b * 0.78 + 1.0 * 0.22;
    }
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget
  ): void {
    if (this.mode === 'off') {
      return;
    }

    this.ensureTargets();
    const rtHalf = this.rtHalf;
    const rtQuarter = this.rtQuarter;
    const rtEighth = this.rtEighth;
    const rtHistory = this.rtHistory;
    const rtStreak = this.rtStreak;
    if (!rtHalf || !rtQuarter || !rtEighth || !rtHistory || !rtStreak) {
      return;
    }

    const preset = FLARE_PRESETS[this.mode];
    const sweepNorm = Math.min(1, this.camSweepSpeed / 1.1);
    const sweepGain = 1.0 + sweepNorm * 0.28;
    const spanMul = preset.streakSpan * (1.0 + sweepNorm * 0.24);
    const isFirst = this.resetHistory ? 1.0 : 0.0;

    // Smooth off-screen slide-in / slide-out fade across [-0.35, 1.35]
    const edgeFadeX =
      smoothstep(-0.35, 0.08, this.lightUvX) * (1.0 - smoothstep(0.92, 1.35, this.lightUvX));
    const edgeFadeY =
      smoothstep(-0.35, 0.08, this.lightUvY) * (1.0 - smoothstep(0.92, 1.35, this.lightUvY));
    const ghostVis =
      this.lightFacingFade *
      edgeFadeX *
      edgeFadeY *
      (0.28 + 0.72 * this.smoothChoirEnergy);

    const prevAutoClear = renderer.autoClear;
    const prevTarget = renderer.getRenderTarget();
    renderer.autoClear = false;

    // Step A: 3-stage peak-preserving smooth downsample (Full -> 1/2 -> 1/4 -> 1/8 + soft-knee extract)
    this.fsQuad.material = this.downsampleMat;
    this.downsampleMat.uniforms.tInput.value = readBuffer.texture;
    (this.downsampleMat.uniforms.uTexelSize.value as THREE.Vector2).set(
      1 / Math.max(1, readBuffer.width),
      1 / Math.max(1, readBuffer.height)
    );
    renderer.setRenderTarget(rtHalf);
    this.fsQuad.render(renderer);

    this.downsampleMat.uniforms.tInput.value = rtHalf.texture;
    (this.downsampleMat.uniforms.uTexelSize.value as THREE.Vector2).set(
      1 / Math.max(1, rtHalf.width),
      1 / Math.max(1, rtHalf.height)
    );
    renderer.setRenderTarget(rtQuarter);
    this.fsQuad.render(renderer);

    this.fsQuad.material = this.extractMat;
    this.extractMat.uniforms.tInput.value = rtQuarter.texture;
    (this.extractMat.uniforms.uTexelSize.value as THREE.Vector2).set(
      1 / Math.max(1, rtQuarter.width),
      1 / Math.max(1, rtQuarter.height)
    );
    this.extractMat.uniforms.uThreshold.value = preset.threshold;
    renderer.setRenderTarget(rtEighth);
    this.fsQuad.render(renderer);

    // Step B: Asymmetric temporal inertia ping-pong on 1/8 buffer (tau 0.12s attack / 0.35s release)
    const readHist = rtHistory[this.historyIndex];
    const writeHist = rtHistory[1 - this.historyIndex];
    this.fsQuad.material = this.temporalMat;
    this.temporalMat.uniforms.tCurrent.value = rtEighth.texture;
    this.temporalMat.uniforms.tHistory.value = readHist.texture;
    this.temporalMat.uniforms.uAttackAlpha.value =
      1.0 - Math.exp(-this.frameDt / TEMPORAL_ATTACK_TAU);
    this.temporalMat.uniforms.uReleaseAlpha.value =
      1.0 - Math.exp(-this.frameDt / TEMPORAL_RELEASE_TAU);
    this.temporalMat.uniforms.uFirstFrame.value = isFirst;
    renderer.setRenderTarget(writeHist);
    this.fsQuad.render(renderer);
    this.historyIndex = 1 - this.historyIndex;
    this.resetHistory = false;

    // Step C: Seamless 6-pass 1D horizontal Gaussian streak (locked)
    this.fsQuad.material = this.streakMat;
    (this.streakMat.uniforms.uTexelSize.value as THREE.Vector2).set(
      1 / Math.max(1, writeHist.width),
      1 / Math.max(1, writeHist.height)
    );
    let srcTex: THREE.Texture = writeHist.texture;
    for (let i = 0; i < STREAK_SPREADS.length; i += 1) {
      const dst = rtStreak[i % 2];
      this.streakMat.uniforms.tInput.value = srcTex;
      this.streakMat.uniforms.uSpread.value = STREAK_SPREADS[i] * spanMul;
      this.streakMat.uniforms.uVerticalSoften.value = i === 0 ? 1.0 : 0.0;
      this.streakMat.uniforms.uCoreLift.value =
        i === STREAK_SPREADS.length - 1 ? 0.36 : 0.0;
      renderer.setRenderTarget(dst);
      this.fsQuad.render(renderer);
      srcTex = dst.texture;
    }

    // Step D: Black-preserving soft-shoulder composite with 3D-locked soft bokeh discs
    this.fsQuad.material = this.compositeMat;
    this.compositeMat.uniforms.tBase.value = readBuffer.texture;
    this.compositeMat.uniforms.tStreak.value = srcTex;
    (this.compositeMat.uniforms.uLightUv.value as THREE.Vector2).set(
      this.lightUvX,
      this.lightUvY
    );
    this.compositeMat.uniforms.uGhostVisibility.value = ghostVis;
    this.compositeMat.uniforms.uStreakIntensity.value = preset.streakIntensity;
    this.compositeMat.uniforms.uGhostIntensity.value = preset.ghostIntensity;
    this.compositeMat.uniforms.uSweepGain.value = sweepGain;

    if (this.renderToScreen) {
      renderer.setRenderTarget(null);
    } else {
      renderer.setRenderTarget(writeBuffer);
    }
    this.fsQuad.render(renderer);

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  override setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    this.targetWidth = w;
    this.targetHeight = h;
    this.compositeMat.uniforms.uAspect.value = w / h;

    if (
      !this.rtHalf ||
      !this.rtQuarter ||
      !this.rtEighth ||
      !this.rtHistory ||
      !this.rtStreak
    ) {
      return;
    }

    const w2 = Math.max(1, Math.floor(w / 2));
    const h2 = Math.max(1, Math.floor(h / 2));
    const w4 = Math.max(1, Math.floor(w / 4));
    const h4 = Math.max(1, Math.floor(h / 4));
    const w8 = Math.max(1, Math.floor(w / 8));
    const h8 = Math.max(1, Math.floor(h / 8));

    this.rtHalf.setSize(w2, h2);
    this.rtQuarter.setSize(w4, h4);
    this.rtEighth.setSize(w8, h8);
    this.rtHistory[0].setSize(w8, h8);
    this.rtHistory[1].setSize(w8, h8);
    this.rtStreak[0].setSize(w8, h8);
    this.rtStreak[1].setSize(w8, h8);
    this.resetHistory = true;
  }

  override dispose(): void {
    this.releaseTargets();

    this.downsampleMat.dispose();
    this.extractMat.dispose();
    this.temporalMat.dispose();
    this.streakMat.dispose();
    this.compositeMat.dispose();
    this.fsQuad.dispose();
  }
}
