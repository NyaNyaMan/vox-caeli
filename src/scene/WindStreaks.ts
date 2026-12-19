import * as THREE from 'three';
import type { AudioFrame } from '../types/audio';
import type { VisualTuningParams } from '../types/tuning';

const STREAK_COUNT = 28;
const Z_MIN = -185;
const Z_MAX = 140;
const X_SPAN = 220;
const Y_MIN = 5;
const Y_MAX = 28;

interface StreakSeed {
  x: number;
  y: number;
  z: number;
  speedMul: number;
  lenMul: number;
}

function createRng(seedInit: number): () => number {
  let seed = seedInit >>> 0;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
}

/**
 * 3D 破风气流丝线（严格 1 次 Draw Call，28 条细长冷白微光流线）：
 * 随波速与音频能量从远景向镜头疾掠，强化空战高速巡航氛围且保持低亮度不糊 Bloom。
 */
export class WindStreaks {
  public readonly lines: THREE.LineSegments;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.LineBasicMaterial;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly streaks: StreakSeed[] = [];
  private readonly posAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;
  private readonly rng = createRng(0x57a9c123);

  constructor() {
    this.positions = new Float32Array(STREAK_COUNT * 2 * 3);
    this.colors = new Float32Array(STREAK_COUNT * 2 * 3);

    for (let i = 0; i < STREAK_COUNT; i += 1) {
      this.streaks.push({
        x: (this.rng() * 2 - 1) * X_SPAN,
        y: Y_MIN + this.rng() * (Y_MAX - Y_MIN),
        z: Z_MIN + this.rng() * (Z_MAX - Z_MIN),
        speedMul: 0.72 + this.rng() * 0.78,
        lenMul: 0.65 + this.rng() * 0.95,
      });
    }

    this.geometry = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(this.colors, 3);
    this.colAttr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('color', this.colAttr);

    this.material = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.lines = new THREE.LineSegments(this.geometry, this.material);
    this.lines.renderOrder = 4;
    this.lines.frustumCulled = false;
  }

  update(dt: number, frame: AudioFrame, params: VisualTuningParams): void {
    const intensity = params.windStreaksIntensity;
    this.lines.visible = intensity > 0.01;
    if (!this.lines.visible) return;

    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0.016;
    const rmsBoost = 1.0 + Math.min(frame.lowMidRms * 0.42, 0.35);
    const baseSpeed = (28 + params.waveScrollSpeed * 1.45) * rmsBoost;
    const baseLength = 12 + params.waveScrollSpeed * 0.28 * rmsBoost;

    // 压低峰值亮度（< 0.52），确保流线保持锐利纤细不引发 Bloom 模糊
    const headR = 0.36 * Math.min(intensity, 1.35);
    const headG = 0.44 * Math.min(intensity, 1.35);
    const headB = 0.52 * Math.min(intensity, 1.35);

    this.material.opacity = Math.min(0.62, 0.32 + intensity * 0.18);

    for (let i = 0; i < STREAK_COUNT; i += 1) {
      const s = this.streaks[i];
      s.z += safeDt * baseSpeed * s.speedMul;

      if (s.z > Z_MAX + 24) {
        s.z = Z_MIN - this.rng() * 35;
        s.x = (this.rng() * 2 - 1) * X_SPAN;
        s.y = Y_MIN + this.rng() * (Y_MAX - Y_MIN);
      }

      // 两端淡入淡出
      const enterFade = Math.min(1, Math.max(0, (s.z - Z_MIN) / 36));
      const exitFade = Math.min(1, Math.max(0, (Z_MAX - s.z) / 36));
      const fade = enterFade * exitFade;

      const len = baseLength * s.lenMul;
      const vi = i * 6;

      // 尾端（暗）
      this.positions[vi] = s.x;
      this.positions[vi + 1] = s.y;
      this.positions[vi + 2] = s.z - len;
      // 尖端（微亮）
      this.positions[vi + 3] = s.x;
      this.positions[vi + 4] = s.y;
      this.positions[vi + 5] = s.z;

      this.colors[vi] = 0;
      this.colors[vi + 1] = 0;
      this.colors[vi + 2] = 0;
      this.colors[vi + 3] = headR * fade;
      this.colors[vi + 4] = headG * fade;
      this.colors[vi + 5] = headB * fade;
    }

    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
