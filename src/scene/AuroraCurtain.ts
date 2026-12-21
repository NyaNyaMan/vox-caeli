import * as THREE from 'three';
import auroraVert from '../shaders/aurora.vert.glsl?raw';
import auroraFrag from '../shaders/aurora.frag.glsl?raw';
import type { VisualTuningParams } from '../types/tuning';
import { STAGE_HALF_Z } from './DualTerrainLayer';

const CURTAIN_WIDTH = 560;
const CURTAIN_HEIGHT = 40;
const CURTAIN_SEGMENTS_X = 64;
const CURTAIN_Z = -STAGE_HALF_Z - 16;
const CURTAIN_ARC_DEPTH = 34;

/**
 * 远景垂直极光频谱光幕（严格 1 次 Draw Call）：
 * 轻微弧形环绕柱状排后方，实时采样 uWaveTex 最新一排让极光随音乐呼吸起伏。
 */
export class AuroraCurtain {
  public readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;

  constructor(waveTex: THREE.DataTexture, texSize: THREE.Vector2) {
    const geom = new THREE.PlaneGeometry(
      CURTAIN_WIDTH,
      CURTAIN_HEIGHT,
      CURTAIN_SEGMENTS_X,
      1
    );
    geom.translate(0, CURTAIN_HEIGHT * 0.5 - 2, 0);

    // 弯曲成柔和的远景地平弧幕
    const pos = geom.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const normX = x / (CURTAIN_WIDTH * 0.5); // -1..1
      const zCurve = normX * normX * CURTAIN_ARC_DEPTH;
      pos.setZ(i, CURTAIN_Z + zCurve);
    }
    pos.needsUpdate = true;

    this.geometry = geom;
    this.material = new THREE.ShaderMaterial({
      vertexShader: auroraVert,
      fragmentShader: auroraFrag,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uWaveTex: { value: waveTex },
        uTexSize: { value: texSize },
        uHeadRow: { value: 0 },
        uTime: { value: 0 },
        uChoirSwell: { value: 0 },
        uIntensity: { value: 0.55 },
        uFogDensity: { value: 0.003 },
        uBloomThreshold: { value: 0.78 },
        uValleyColor: { value: new THREE.Color('#123a7a') },
        uSlopeColor: { value: new THREE.Color('#28d0dc') },
        uPeakColor: { value: new THREE.Color('#ffbe55') },
      },
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.renderOrder = -2;
    this.mesh.frustumCulled = false;
  }

  update(
    elapsedTime: number,
    headRow: number,
    choirDrive: number,
    params: VisualTuningParams
  ): void {
    this.mesh.visible = params.auroraIntensity > 0.01;
    if (!this.mesh.visible) return;

    const u = this.material.uniforms;
    u.uHeadRow.value = headRow;
    u.uTime.value = elapsedTime;
    u.uChoirSwell.value = choirDrive;
    u.uIntensity.value = params.auroraIntensity;
    u.uFogDensity.value = params.fogDensity;
    u.uBloomThreshold.value = params.bloomThreshold;
    (u.uValleyColor.value as THREE.Color).set(params.palette.valleyColor);
    (u.uSlopeColor.value as THREE.Color).set(params.palette.slopeColor);
    (u.uPeakColor.value as THREE.Color).set(params.palette.peakColor);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
