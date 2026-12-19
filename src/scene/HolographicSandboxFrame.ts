import * as THREE from 'three';
import type { VisualTuningParams } from '../types/tuning';

const GRID_HALF_X = 320;
const GRID_Z_MIN = -220;
const GRID_Z_MAX = 200;
const SEG_LEN_X = 48;
const SEG_LEN_Z = 36;

const GRATICULE_VERT = /* glsl */ `
attribute float aAlpha;
attribute float aIsMajor;

varying float vAlpha;
varying float vIsMajor;
varying vec3 vWorldPos;
varying float vViewDist;

void main() {
  vAlpha = aAlpha;
  vIsMajor = aIsMajor;
  vWorldPos = position;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vViewDist = max(-mvPosition.z, 1.0);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const GRATICULE_FRAG = /* glsl */ `
uniform vec3 uDatumColor;
uniform vec3 uSlopeColor;
uniform float uGridOpacity;
uniform float uFogStart;
uniform float uFogDensity;
uniform float uBloomThreshold;

varying float vAlpha;
varying float vIsMajor;
varying vec3 vWorldPos;
varying float vViewDist;

void main() {
  float xNorm = (vWorldPos.x + 320.0) / 640.0;
  float zNorm = (vWorldPos.z + 220.0) / 420.0;

  float xFade = smoothstep(0.0, 0.16, xNorm) * (1.0 - smoothstep(0.84, 1.0, xNorm));
  float zFade = smoothstep(0.0, 0.10, zNorm) * (1.0 - smoothstep(0.82, 1.0, zNorm));

  // 克制的经纬线对比：退居衬托彩色点阵星海的配角位置
  vec3 majorCol = min(vec3(0.56, 0.70, 0.94), vec3(uBloomThreshold * 0.56));
  vec3 minorCol = min(mix(uDatumColor, uSlopeColor, 0.18), vec3(uBloomThreshold * 0.34));
  vec3 col = mix(minorCol, majorCol, vIsMajor);

  float fogDist = max(0.0, vViewDist - uFogStart);
  float fogTerm = fogDist * uFogDensity * 0.86;
  float fogFactor = exp(-(fogTerm * fogTerm));

  gl_FragColor = vec4(col, vAlpha * uGridOpacity * xFade * zFade * fogFactor);
}
`;

/**
 * 3 层克制的航空星图经纬参考线（严格 1 次 Draw Call）：
 * - 主基准层（y = 0.06）：96 间距主干线 (0.32) + 32 间距极淡细分线 (0.07)
 * - 高空错层（y = +18）：稀疏极淡平行参考网 (0.07)
 * - 低空错层（y = -12）：稀疏极淡纵深参考网 (0.06)
 */
export class HolographicSandboxFrame {
  public readonly lines: THREE.LineSegments;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;

  constructor() {
    const positions: number[] = [];
    const alphas: number[] = [];
    const majors: number[] = [];

    const addGridLayer = (
      y: number,
      stepX: number,
      stepZ: number,
      majorEveryX: number,
      majorEveryZ: number,
      majorAlpha: number,
      minorAlpha: number,
      highlightMajor: boolean
    ): void => {
      // 经线（沿 Z 纵深延伸）
      for (let x = -GRID_HALF_X, idx = 0; x <= GRID_HALF_X; x += stepX, idx += 1) {
        const isMajor = majorEveryX > 0 && idx % majorEveryX === 0;
        const a = isMajor ? majorAlpha : minorAlpha;
        if (a <= 0.001) continue;
        const m = highlightMajor && isMajor ? 1.0 : 0.0;
        for (let z = GRID_Z_MIN; z < GRID_Z_MAX; z += SEG_LEN_Z) {
          const zNext = Math.min(GRID_Z_MAX, z + SEG_LEN_Z);
          positions.push(x, y, z, x, y, zNext);
          alphas.push(a, a);
          majors.push(m, m);
        }
      }
      // 纬线（沿 X 横向平行）
      for (let z = GRID_Z_MIN, idx = 0; z <= GRID_Z_MAX; z += stepZ, idx += 1) {
        const isMajor = majorEveryZ > 0 && idx % majorEveryZ === 0;
        const a = isMajor ? majorAlpha : minorAlpha;
        if (a <= 0.001) continue;
        const m = highlightMajor && isMajor ? 1.0 : 0.0;
        for (let x = -GRID_HALF_X; x < GRID_HALF_X; x += SEG_LEN_X) {
          const xNext = Math.min(GRID_HALF_X, x + SEG_LEN_X);
          positions.push(x, y, z, xNext, y, z);
          alphas.push(a, a);
          majors.push(m, m);
        }
      }
    };

    // 主基准层：96 间距克制主干线 (0.32)，32 间距极淡细分线 (0.07)
    addGridLayer(0.06, 32, 32, 3, 3, 0.32, 0.07, true);
    // 高空辅助错层（y = +18）
    addGridLayer(18.0, 192, 144, 1, 1, 0.07, 0.0, false);
    // 低空辅助错层（y = -12）
    addGridLayer(-12.0, 192, 144, 1, 1, 0.06, 0.0, false);

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    this.geometry.setAttribute('aAlpha', new THREE.Float32BufferAttribute(alphas, 1));
    this.geometry.setAttribute('aIsMajor', new THREE.Float32BufferAttribute(majors, 1));

    this.material = new THREE.ShaderMaterial({
      vertexShader: GRATICULE_VERT,
      fragmentShader: GRATICULE_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      uniforms: {
        uDatumColor: { value: new THREE.Color('#72a0d0') },
        uSlopeColor: { value: new THREE.Color('#28cdd8') },
        uGridOpacity: { value: 1.0 },
        uFogStart: { value: 124.0 },
        uFogDensity: { value: 0.0032 },
        uBloomThreshold: { value: 0.86 },
      },
    });

    this.lines = new THREE.LineSegments(this.geometry, this.material);
    this.lines.renderOrder = 0;
    this.lines.frustumCulled = false;
  }

  update(params: VisualTuningParams): void {
    this.lines.visible = params.showSandboxFrame && params.gridOpacity > 0.01;
    if (!this.lines.visible) return;

    const u = this.material.uniforms;
    u.uGridOpacity.value = params.gridOpacity;
    u.uFogStart.value = params.sourceDistance * 1.18;
    u.uFogDensity.value = params.fogDensity;
    u.uBloomThreshold.value = params.bloomThreshold;
    (u.uDatumColor.value as THREE.Color).set(params.palette.datumColor);
    (u.uSlopeColor.value as THREE.Color).set(params.palette.slopeColor);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
