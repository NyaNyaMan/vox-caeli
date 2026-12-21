import * as THREE from 'three';
import type { AudioFrame } from '../types/audio';
import type { CameraModeOverride, VisualTuningParams } from '../types/tuning';
import { STAGE_HALF_Z } from '../scene/DualTerrainLayer';

export type CruiseViewState =
  | 'hero-diagonal'
  | 'bar-low-rake'
  | 'crest-side-track'
  | 'banked-orbit'
  | 'high-horizon';

export type MaxWaveHeightSampler = (worldX: number, worldZ: number, radius: number) => number;

const SHOT_SEQUENCE: readonly CruiseViewState[] = [
  'hero-diagonal',
  'bar-low-rake',
  'crest-side-track',
  'banked-orbit',
  'high-horizon',
];

const BASE_FOV_DEG = 56.0;
const MAX_FOV_BOOST_DEG = 6.5;
const DEG_TO_RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;
const VEL_EPS = 0.04;
const WAVE_ROWS_REF = 210;
const WORLD_UNITS_PER_ROW = (STAGE_HALF_Z * 2) / WAVE_ROWS_REF;
const MAX_FLOOR_ACCEL = 18.0;
const ABSOLUTE_GROUND_FLOOR_Y = 3.5;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * 解析二阶临界阻尼弹簧（Critically Damped Spring / SmoothDamp）：
 * 维持连续位置与速度状态，彻底消除机械起停与折线顿挫。
 */
class CriticallyDampedSpring {
  public value = 0;
  public velocity = 0;
  private initialized = false;

  reset(value: number, velocity = 0): void {
    this.value = value;
    this.velocity = velocity;
    this.initialized = true;
  }

  step(target: number, smoothTime: number, dt: number): number {
    if (!this.initialized) {
      this.reset(target, 0);
      return target;
    }
    const st = Math.max(0.05, smoothTime);
    const omega = 2.0 / st;
    const x = omega * dt;
    const exp = 1.0 / (1.0 + x + 0.48 * x * x + 0.235 * x * x * x);
    const delta = this.value - target;
    const temp = (this.velocity + omega * delta) * dt;
    this.velocity = (this.velocity - omega * temp) * exp;
    this.value = target + (delta + temp) * exp;
    return this.value;
  }

  clampLow(minValue: number): void {
    if (this.value < minValue) {
      this.value = minValue;
      if (this.velocity < 0) {
        this.velocity = 0;
      }
    }
  }
}

class CriticallyDampedVec3 {
  private readonly x = new CriticallyDampedSpring();
  private readonly y = new CriticallyDampedSpring();
  private readonly z = new CriticallyDampedSpring();

  reset(pos: THREE.Vector3, vel?: THREE.Vector3): void {
    this.x.reset(pos.x, vel?.x ?? 0);
    this.y.reset(pos.y, vel?.y ?? 0);
    this.z.reset(pos.z, vel?.z ?? 0);
  }

  step(target: THREE.Vector3, smoothTime: number, dt: number, out: THREE.Vector3): THREE.Vector3 {
    out.set(
      this.x.step(target.x, smoothTime, dt),
      this.y.step(target.y, smoothTime, dt),
      this.z.step(target.z, smoothTime, dt)
    );
    return out;
  }

  clampLowY(minY: number): void {
    this.y.clampLow(minY);
  }
}

interface RawPose {
  px: number;
  py: number;
  pz: number;
  lx: number;
  ly: number;
  lz: number;
  rollBiasDeg: number;
  followWaveFloor?: boolean;
  waveFloorOffset?: number;
}

/**
 * 贴浪低空巡航连续曲线分镜：
 * - 回归贴近群山山脊的低空视野（py ≈ 10 ~ 24），以轻俯/平视望向起伏远山
 * - 配合 12° ~ 22° 柔顺压坡度侧倾，保留“贴着群山滑翔”的包裹纵深感
 */
function sampleContinuousShot(shot: CruiseViewState, phase: number, sourceDistance: number): RawPose {
  const d = clamp(sourceDistance, 55, 200);
  const zSrc = -STAGE_HALF_Z;

  switch (shot) {
    case 'hero-diagonal':
      // 招牌低空斜切主视觉：清晰看见远山波浪滚过中近景
      return {
        px: d * 0.42 + Math.sin(phase * 0.52) * d * 0.48,
        py: 15.5 + Math.sin(phase * 0.38 + 0.6) * 2.8,
        pz: zSrc + d * 1.12 + Math.cos(phase * 0.45) * d * 0.22,
        lx: Math.sin(phase * 0.52 - 0.32) * 28 - 6,
        ly: 4.2 + Math.sin(phase * 0.31) * 1.0,
        lz: zSrc + 38 + Math.cos(phase * 0.36) * 14,
        rollBiasDeg: 14.0 + Math.sin(phase * 0.42) * 4.0,
      };

    case 'bar-low-rake':
      // 极低空贴浪散景掠过：近景彩色光点化作柔和 Bokeh 大光斑呼啸划过屏底
      return {
        px: -d * 0.48 + Math.sin(phase * 0.48 + 0.4) * d * 0.42,
        py: 10.2 + Math.cos(phase * 0.54) * 1.6,
        pz: zSrc + d * 1.24 + Math.sin(phase * 0.42) * d * 0.22,
        lx: 22 + Math.cos(phase * 0.38) * 24,
        ly: 4.5 + Math.sin(phase * 0.41) * 0.8,
        lz: zSrc + 28 + Math.sin(phase * 0.35) * 12,
        rollBiasDeg: -12.0 + Math.cos(phase * 0.45) * 4.5,
        followWaveFloor: true,
        waveFloorOffset: 2.0,
      };

    case 'crest-side-track':
      // 低空侧向追踪：贴脊起伏与动态压坡度斜掠波浪
      return {
        px: Math.sin(phase * 0.6 + 0.9) * d * 0.74,
        py: 14.5 + Math.cos(phase * 0.46) * 3.4,
        pz: zSrc + d * 1.04 + Math.sin(phase * 0.42) * d * 0.2,
        lx: Math.sin(phase * 0.6 + 1.28) * 30,
        ly: 4.0 + Math.cos(phase * 0.39) * 1.0,
        lz: zSrc + 34,
        rollBiasDeg: Math.sin(phase * 0.56 + 0.4) * 17.5,
      };

    case 'banked-orbit':
      // 侧身压坡度大弧线盘旋
      return {
        px: Math.sin(phase * 0.56 + 1.7) * d * 0.86,
        py: 18.5 + Math.sin(phase * 0.34) * 3.2,
        pz: zSrc + d * 1.1 + Math.cos(phase * 0.56 + 1.7) * d * 0.24,
        lx: Math.sin(phase * 0.56 + 2.05) * 22,
        ly: 3.6,
        lz: zSrc + 44,
        rollBiasDeg: -17.5 + Math.cos(phase * 0.4) * 4.5,
      };

    case 'high-horizon':
      // 轻抬俯瞰视野（克制高度，保持山脊剪影与透视）
      return {
        px: Math.sin(phase * 0.34 + 0.5) * d * 0.56,
        py: 24.5 + Math.sin(phase * 0.28) * 3.2,
        pz: zSrc + d * 1.2 + Math.cos(phase * 0.34) * d * 0.16,
        lx: Math.sin(phase * 0.34 + 0.2) * 18,
        ly: 3.0,
        lz: zSrc + 54,
        rollBiasDeg: Math.sin(phase * 0.28) * 12.0,
      };
  }
}

export class FlightCameraController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly posSpring = new CriticallyDampedVec3();
  private readonly lookSpring = new CriticallyDampedVec3();
  private readonly rollSpring = new CriticallyDampedSpring();
  private readonly fovSpring = new CriticallyDampedSpring();
  private readonly turnRateSpring = new CriticallyDampedSpring();
  private readonly rsYawSpring = new CriticallyDampedSpring();
  private readonly rsPitchSpring = new CriticallyDampedSpring();
  private readonly rsRollSpring = new CriticallyDampedSpring();

  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly seedPosVel = new THREE.Vector3();
  private readonly seedLookVel = new THREE.Vector3();
  private readonly smoothedPos = new THREE.Vector3();
  private readonly smoothedLook = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly bankedUp = new THREE.Vector3();
  private readonly lookMatrix = new THREE.Matrix4();
  private readonly lookOffsetEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly lookOffsetQuat = new THREE.Quaternion();

  private rsInputX = 0;
  private rsInputY = 0;

  private kickThrustDrive = 0;
  private kickThrustEnvelope = 0;
  private rumbleTarget = 0;
  private rumbleEnvelope = 0;
  private rumblePhase = 0;

  private state: CruiseViewState = 'hero-diagonal';
  private lastModeOverride: CameraModeOverride = 'auto';
  private flightPhase = 0.6;
  private shotElapsed = 0;
  private flightEnergy = 0;
  private pendingCutSnap = false;
  private prevYaw = 0;
  private hasPrevYaw = false;
  private prevRms = 0;
  private smoothedFloorY = 0;
  private smoothedFloorVel = 0;
  private hasFloor = false;
  private initialized = false;

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  getState(): CruiseViewState {
    return this.state;
  }

  /**
   * 接收手柄右摇杆临时视角微调输入 [-1, 1]，松手后经弹簧阻尼平滑回正。
   */
  setRightStickInput(x: number, y: number): void {
    this.rsInputX = clamp(Number.isFinite(x) ? x : 0, -1, 1);
    this.rsInputY = clamp(Number.isFinite(y) ? y : 0, -1, 1);
  }

  /**
   * 切换到下一个连续运动机位（总以非零初速度切入，禁止静止起步）。
   */
  triggerNextShot(): CruiseViewState {
    const idx = SHOT_SEQUENCE.indexOf(this.state);
    this.state = SHOT_SEQUENCE[(idx + 1) % SHOT_SEQUENCE.length];
    this.shotElapsed = 0;
    // 推进相位错开 1.15 rad，确保每次切入都落在动感十足的弧线中段
    this.flightPhase += 1.15;
    this.pendingCutSnap = true;
    return this.state;
  }

  update(
    dt: number,
    elapsedTime: number,
    frame: AudioFrame,
    params: VisualTuningParams,
    sampleLocalMaxWaveHeight: MaxWaveHeightSampler
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0.016;
    const interval = Math.max(5.0, params.camSwitchInterval);
    const smoothness = clamp(params.cameraSmoothness, 0.3, 2.5);
    const maxRollRad = clamp(params.maxRollDeg, 0, 30) * DEG_TO_RAD;

    // 播放态起飞加速 (~1.65s) 与暂停/曲终减速滑翔 (~1.85s) 包络
    const isPlaying = frame.isPlaying;
    const energyTarget = isPlaying ? 1.0 : 0.0;
    const energyTau = isPlaying ? 0.55 : 0.62;
    this.flightEnergy +=
      (energyTarget - this.flightEnergy) * (1.0 - Math.exp(-safeDt / energyTau));
    const e = clamp(this.flightEnergy, 0, 1);

    const driftAmp = clamp(params.airDrift, 0, 2.0) * (0.28 + 0.72 * e);
    const idleMaxRollRad = 2.5 * DEG_TO_RAD;
    const effectiveMaxRollRad = idleMaxRollRad + (maxRollRad - idleMaxRollRad) * e;
    const rollDynamicScale = 0.12 + 0.88 * e;

    const rmsNorm = clamp(frame.lowMidRms * 1.15, 0, 1);
    const rmsDelta = frame.lowMidRms - this.prevRms;
    this.prevRms = frame.lowMidRms;

    if (params.cameraMode !== this.lastModeOverride) {
      this.lastModeOverride = params.cameraMode;
      this.shotElapsed = 0;
      if (params.cameraMode !== 'auto') {
        const switchingShot = params.cameraMode !== this.state;
        this.state = params.cameraMode;
        if (switchingShot && params.camSwitchStyle === 'cut') {
          this.pendingCutSnap = true;
        }
      }
    }

    // 未播放待机保持 20% 极缓巡航飘移，播放后平滑加速至 100%
    const activeFactor = 0.2 + 0.8 * e;
    const speedMul =
      Math.max(0.25, params.flightSpeed) * activeFactor * (1.0 + rmsNorm * 0.24 * e);
    const phaseRate = 0.56 * speedMul;
    this.flightPhase += safeDt * phaseRate;

    if (params.cameraMode === 'auto') {
      // 仅在真正播放且起飞达到阈值后才推进自动导演切镜计时器
      if (isPlaying && e > 0.35) {
        this.shotElapsed += safeDt * speedMul;
        const phraseRise =
          rmsDelta > 0.13 && frame.lowMidRms > 0.3 && this.shotElapsed >= interval * 0.55;
        if (this.shotElapsed >= interval || phraseRise) {
          const idx = SHOT_SEQUENCE.indexOf(this.state);
          this.state = SHOT_SEQUENCE[(idx + 1) % SHOT_SEQUENCE.length];
          this.shotElapsed = 0;
          this.flightPhase += 1.05;
          if (params.camSwitchStyle === 'cut') {
            this.pendingCutSnap = true;
          }
        }
      }
    } else {
      // 锁定机位：彻底暂停自动切镜计时器，严守当前机位
      this.state = params.cameraMode;
      this.shotElapsed = 0;
    }

    // 1) 采样当前连续曲线轨迹
    const raw = sampleContinuousShot(this.state, this.flightPhase, params.sourceDistance);

    // 2) 气流呼吸微动（三组非整数倍低频波：0.09Hz / 0.17Hz / 0.29Hz）
    const driftY =
      (Math.sin(elapsedTime * TWO_PI * 0.09) * 0.5 +
        Math.sin(elapsedTime * TWO_PI * 0.17 + 1.3) * 0.3 +
        Math.sin(elapsedTime * TWO_PI * 0.29 + 2.7) * 0.2) *
      0.9 *
      driftAmp;
    const driftPitch =
      (Math.sin(elapsedTime * TWO_PI * 0.11 + 0.8) * 0.6 +
        Math.sin(elapsedTime * TWO_PI * 0.23 + 2.1) * 0.4) *
      0.48 *
      driftAmp;
    const driftRollRad =
      (Math.sin(elapsedTime * TWO_PI * 0.09 + 1.9) * 0.55 +
        Math.cos(elapsedTime * TWO_PI * 0.17 + 0.4) * 0.45) *
      1.6 *
      DEG_TO_RAD *
      driftAmp;

    // 待机基准高度保护（防止待机贴得过低），随起飞包络 e 在 ~1.6s 内平滑过渡到目标巡航高度
    const idleMinY = Math.max(raw.py, 15.5);
    const baseCruiseY = idleMinY + (raw.py - idleMinY) * e + driftY;

    this.desiredPos.set(raw.px, baseCruiseY, raw.pz);
    this.desiredLook.set(raw.lx, raw.ly + driftPitch, raw.lz);

    // 3) 迎波前瞻预瞄（提前 ~0.45s ~ 0.78s 波程）+ 加速度受限的软包络滤波
    const clearance = Math.max(3.0, params.cameraMinClearance);
    const waveSpeedUnits = Math.max(10.0, params.waveScrollSpeed * WORLD_UNITS_PER_ROW);
    const lookAheadNear = clamp(waveSpeedUnits * 0.45, 16.0, 52.0);
    const lookAheadFar = clamp(waveSpeedUnits * 0.78, 28.0, 86.0);
    const lookDx = this.desiredLook.x - this.desiredPos.x;

    const hUnder = sampleLocalMaxWaveHeight(this.desiredPos.x, this.desiredPos.z, 24);
    const hMid = sampleLocalMaxWaveHeight(
      this.desiredPos.x + lookDx * 0.14,
      this.desiredPos.z - lookAheadNear,
      26
    );
    const hFar = sampleLocalMaxWaveHeight(
      this.desiredPos.x + lookDx * 0.28,
      this.desiredPos.z - lookAheadFar,
      28
    );
    const envelopeH = Math.max(hUnder, hMid * 0.96, hFar * 0.88);
    const rawFloorY = Math.max(clearance, envelopeH + clearance);

    if (!this.hasFloor || !this.initialized || this.pendingCutSnap) {
      this.smoothedFloorY = rawFloorY;
      this.smoothedFloorVel = 0;
      this.hasFloor = true;
    } else {
      // 非对称平滑时间（上升 0.52s，回落 1.75s）+ 最大垂直爬升加速度限制，彻底消除减速带感
      const floorTau = (rawFloorY > this.smoothedFloorY ? 0.52 : 1.75) * smoothness;
      const targetVel = (rawFloorY - this.smoothedFloorY) / Math.max(0.15, floorTau);
      const maxDv = MAX_FLOOR_ACCEL * safeDt;
      const dv = clamp(targetVel - this.smoothedFloorVel, -maxDv, maxDv);
      this.smoothedFloorVel += dv;
      this.smoothedFloorY = Math.max(clearance, this.smoothedFloorY + this.smoothedFloorVel * safeDt);
    }

    if (raw.followWaveFloor) {
      this.desiredPos.y = Math.max(
        baseCruiseY,
        this.smoothedFloorY + (raw.waveFloorOffset ?? 2.2) + driftY * 0.45
      );
    } else {
      this.desiredPos.y = Math.max(baseCruiseY, this.smoothedFloorY);
    }

    // 视线 y 仅跟随避让抬升量的 28%，稳住远方地平线呈现柔和仰掠感
    const liftDelta = Math.max(0, this.desiredPos.y - baseCruiseY);
    this.desiredLook.y += liftDelta * 0.28;

    // 4) 首次启动或硬切：预注入解析切线速度，确保镜头在“已运动状态”下丝滑切入
    if (!this.initialized || this.pendingCutSnap) {
      const nextRaw = sampleContinuousShot(
        this.state,
        this.flightPhase + phaseRate * VEL_EPS,
        params.sourceDistance
      );
      this.seedPosVel.set(
        (nextRaw.px - raw.px) / VEL_EPS,
        raw.followWaveFloor ? 0 : (nextRaw.py - raw.py) / VEL_EPS,
        (nextRaw.pz - raw.pz) / VEL_EPS
      );
      this.seedLookVel.set(
        (nextRaw.lx - raw.lx) / VEL_EPS,
        (nextRaw.ly - raw.ly) / VEL_EPS,
        (nextRaw.lz - raw.lz) / VEL_EPS
      );

      // 计算切入瞬间的初始转向角速度用于同步压坡度
      const yaw0 = Math.atan2(raw.lx - raw.px, raw.lz - raw.pz);
      const yaw1 = Math.atan2(nextRaw.lx - nextRaw.px, nextRaw.lz - nextRaw.pz);
      const initTurnRate = Math.atan2(Math.sin(yaw1 - yaw0), Math.cos(yaw1 - yaw0)) / VEL_EPS;
      const rollScale = clamp(params.maxRollDeg / 22.0, 0, 1.35) * rollDynamicScale;
      const initRoll =
        clamp(
          -initTurnRate * 1.65 * rollDynamicScale + raw.rollBiasDeg * DEG_TO_RAD * rollScale,
          -effectiveMaxRollRad,
          effectiveMaxRollRad
        ) +
        driftRollRad * (0.25 + 0.75 * e);

      this.posSpring.reset(this.desiredPos, this.seedPosVel);
      this.lookSpring.reset(this.desiredLook, this.seedLookVel);
      this.turnRateSpring.reset(initTurnRate, 0);
      this.rollSpring.reset(initRoll, 0);
      this.prevYaw = yaw0;
      this.hasPrevYaw = true;

      if (!this.initialized) {
        this.fovSpring.reset(BASE_FOV_DEG, 0);
      }
      this.initialized = true;
      this.pendingCutSnap = false;
    }

    // 5) 独立二阶临界阻尼弹簧（lookSpring 响应快于机身位移，形成自然领航/滞后）
    const posSmoothTime = 0.85 * smoothness;
    const lookSmoothTime = 0.52 * smoothness;
    const rollSmoothTime = 0.65 * smoothness;

    this.posSpring.step(this.desiredPos, posSmoothTime, safeDt, this.smoothedPos);
    this.lookSpring.step(this.desiredLook, lookSmoothTime, safeDt, this.smoothedLook);

    // 仅保留极低阈值的绝对底面防穿地兜底；所有波峰避让 100% 经过二阶阻尼弹簧输出
    if (this.smoothedPos.y < ABSOLUTE_GROUND_FLOOR_Y) {
      this.smoothedPos.y = ABSOLUTE_GROUND_FLOOR_Y;
      this.posSpring.clampLowY(ABSOLUTE_GROUND_FLOOR_Y);
    }

    // 6) 真实滚转-偏航耦合（Roll-Yaw Coupling）：按当前飞行轨迹水平转向角速度动态压坡度
    const dx = this.smoothedLook.x - this.smoothedPos.x;
    const dz = this.smoothedLook.z - this.smoothedPos.z;
    const currentYaw = Math.atan2(dx, dz);
    let rawTurnRate = 0;
    if (this.hasPrevYaw) {
      const yawDelta = Math.atan2(Math.sin(currentYaw - this.prevYaw), Math.cos(currentYaw - this.prevYaw));
      rawTurnRate = yawDelta / safeDt;
    }
    this.prevYaw = currentYaw;
    this.hasPrevYaw = true;

    const smoothTurnRate = this.turnRateSpring.step(clamp(rawTurnRate, -0.45, 0.45), 0.35 * smoothness, safeDt);
    const rollScale = clamp(params.maxRollDeg / 22.0, 0, 1.35) * rollDynamicScale;
    const biasRollRad = raw.rollBiasDeg * DEG_TO_RAD * rollScale;
    const targetRollRad =
      clamp(
        -smoothTurnRate * 1.65 * rollDynamicScale + biasRollRad,
        -effectiveMaxRollRad,
        effectiveMaxRollRad
      ) +
      driftRollRad * (0.25 + 0.75 * e);
    const smoothedRoll = this.rollSpring.step(targetRollRad, rollSmoothTime, safeDt);

    // 6.5) 丝滑航空引擎共振与持续加力推背 FOV（连续相位，零硬跳/零抽搐）
    const kickScale = clamp(params.kickCameraImpact, 0, 2.0) * e;
    if (frame.kickImpulse > 0.01 && kickScale > 0.001) {
      this.kickThrustDrive = Math.min(1.0, this.kickThrustDrive + frame.kickImpulse * 0.62);
      this.rumbleTarget = Math.min(1.0, this.rumbleTarget + frame.kickImpulse * 0.85);
    }

    const thrustDriveDecay = isPlaying ? 0.55 : 0.35;
    this.kickThrustDrive *= Math.exp(-safeDt / thrustDriveDecay);
    if (this.kickThrustDrive < 1e-4) {
      this.kickThrustDrive = 0;
    }
    this.rumbleTarget *= Math.exp(-safeDt / 0.32);
    if (this.rumbleTarget < 1e-4) {
      this.rumbleTarget = 0;
    }

    // 柔和起势 Attack 0.21s / 舒缓回落 Release 1.20s，绝不随单拍鼓点抽动
    const thrustTau = this.kickThrustDrive > this.kickThrustEnvelope ? 0.21 : 1.2;
    this.kickThrustEnvelope +=
      (this.kickThrustDrive - this.kickThrustEnvelope) * (1.0 - Math.exp(-safeDt / thrustTau));
    if (this.kickThrustEnvelope < 1e-4) {
      this.kickThrustEnvelope = 0;
    }
    const kickFovBoost = clamp(this.kickThrustEnvelope * 1.15 * kickScale, 0, 1.85);

    // 机身细腻低频共振包络（Attack 0.045s / Release 0.32s），相位单调连续绝不重置
    const rumbleTau = this.rumbleTarget > this.rumbleEnvelope ? 0.045 : 0.32;
    this.rumbleEnvelope +=
      (this.rumbleTarget - this.rumbleEnvelope) * (1.0 - Math.exp(-safeDt / rumbleTau));
    if (this.rumbleEnvelope < 1e-4) {
      this.rumbleEnvelope = 0;
    }
    this.rumblePhase += safeDt * 58.0;

    const rumble = clamp(this.rumbleEnvelope * kickScale, 0, 1.6);
    const p = this.rumblePhase;
    const rumbleRollRad =
      (Math.sin(p) * 0.6 + Math.sin(p * 1.73 + 0.8) * 0.4) * 0.15 * DEG_TO_RAD * rumble;
    const rumblePitchRad =
      (Math.cos(p * 1.29 + 1.1) * 0.65 + Math.sin(p * 2.11) * 0.35) * 0.055 * DEG_TO_RAD * rumble;
    const rumbleX = Math.sin(p * 1.17 + 0.4) * 0.028 * rumble;
    const rumbleY = Math.cos(p * 1.53 + 2.0) * 0.035 * rumble;

    this.camera.position.copy(this.smoothedPos);

    // 7) 动态 FOV（基准能量 + 平滑加力推背流统一经过二阶临界阻尼弹簧）
    const desiredFov =
      BASE_FOV_DEG +
      MAX_FOV_BOOST_DEG * params.dynamicFovStrength * clamp(rmsNorm * 1.15, 0, 1) * e +
      kickFovBoost;
    const nextFov = this.fovSpring.step(desiredFov, 0.55 * smoothness, safeDt);
    if (Math.abs(nextFov - this.camera.fov) > 0.005) {
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }

    // 无万向节死锁姿态构造
    this.forward.subVectors(this.smoothedLook, this.smoothedPos).normalize();
    this.bankedUp.copy(this.worldUp).applyAxisAngle(this.forward, smoothedRoll + rumbleRollRad);
    this.lookMatrix.lookAt(this.smoothedPos, this.smoothedLook, this.bankedUp);
    this.camera.quaternion.setFromRotationMatrix(this.lookMatrix);

    // 极微幅机身共振位移（严格护稳地平线，不污染轨迹弹簧）
    if (rumble > 0.001) {
      this.camera.position.x += rumbleX;
      this.camera.position.y += rumbleY;
    }

    // 8) 手柄右摇杆临时俯仰/偏航/滚转偏移 + 极微俯仰共振（静息时严格归零）
    const rsSmooth = 0.28 * smoothness;
    const rsYaw = this.rsYawSpring.step(-this.rsInputX * 22.0 * DEG_TO_RAD, rsSmooth, safeDt);
    const rsPitch = this.rsPitchSpring.step(-this.rsInputY * 14.0 * DEG_TO_RAD, rsSmooth, safeDt);
    const rsRoll = this.rsRollSpring.step(-this.rsInputX * 9.0 * DEG_TO_RAD, rsSmooth, safeDt);
    const totalPitchOffset = rsPitch + rumblePitchRad;
    if (
      Math.abs(rsYaw) > 1e-4 ||
      Math.abs(totalPitchOffset) > 1e-4 ||
      Math.abs(rsRoll) > 1e-4
    ) {
      this.lookOffsetEuler.set(totalPitchOffset, rsYaw, rsRoll, 'YXZ');
      this.lookOffsetQuat.setFromEuler(this.lookOffsetEuler);
      this.camera.quaternion.multiply(this.lookOffsetQuat);
    }
  }
}
