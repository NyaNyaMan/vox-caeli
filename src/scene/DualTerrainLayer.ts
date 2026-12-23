import * as THREE from 'three';
import mountainVert from '../shaders/mountain.vert.glsl?raw';
import mountainFrag from '../shaders/mountain.frag.glsl?raw';
import datumVert from '../shaders/datum.vert.glsl?raw';
import datumFrag from '../shaders/datum.frag.glsl?raw';
import spectrumLineVert from '../shaders/spectrumLine.vert.glsl?raw';
import spectrumLineFrag from '../shaders/spectrumLine.frag.glsl?raw';
import type { AudioFrame } from '../types/audio';
import type { DensityPreset, VisualTuningParams } from '../types/tuning';

export const STAGE_HALF_X = 280;
export const STAGE_HALF_Z = 180;

const WAVE_COLS = 300;
const WAVE_ROWS = 210;
const MAX_COMMITS_PER_FRAME = 4;

const DENSITY_GRIDS: Record<DensityPreset, { cols: number; rows: number }> = {
  low: { cols: 220, rows: 150 }, // 33,000 pts / layer
  medium: { cols: 300, rows: 210 }, // 63,000 pts / layer（单位网格内极紧致城市星海）
  high: { cols: 380, rows: 270 }, // 102,600 pts / layer
};

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function sampleInterpolated(arr: Float32Array, u: number): number {
  const len = arr.length;
  if (len === 0) return 0;
  const f = clamp(u, 0, 1) * (len - 1);
  const i0 = Math.floor(f);
  const i1 = Math.min(i0 + 1, len - 1);
  return arr[i0] * (1 - (f - i0)) + arr[i1] * (f - i0);
}

/**
 * 构建大跨度无边界舞台共享点阵 [-STAGE_HALF_X, +STAGE_HALF_X] × [-STAGE_HALF_Z, +STAGE_HALF_Z]。
 */
function buildStageGridGeometry(cols: number, rows: number): THREE.BufferGeometry {
  const count = cols * rows;
  const positions = new Float32Array(count * 3);
  const dx = (STAGE_HALF_X * 2) / (cols - 1);
  const dz = (STAGE_HALF_Z * 2) / (rows - 1);
  let cursor = 0;

  for (let r = 0; r < rows; r += 1) {
    const z = -STAGE_HALF_Z + r * dz;
    for (let c = 0; c < cols; c += 1) {
      positions[cursor] = -STAGE_HALF_X + c * dx;
      positions[cursor + 1] = 0;
      positions[cursor + 2] = z;
      cursor += 3;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geometry;
}

/**
 * 与点阵波源排（z = -STAGE_HALF_Z）严格 1:1 共用完全相同 X 坐标的面向相机极细激光丝几何体。
 * 每根光丝为 4 顶点 / 2 三角形索引面片，在顶点着色器沿视图水平方向展开极窄宽度并保持单次 Draw Call。
 */
function buildFilamentGeometry(gridCols: number): THREE.BufferGeometry {
  const stride = gridCols >= 300 ? 2 : 1;
  const dx = (STAGE_HALF_X * 2) / (gridCols - 1);

  const positions: number[] = [];
  const localYs: number[] = [];
  const sides: number[] = [];
  const indices: number[] = [];
  let baseIdx = 0;

  for (let c = 0; c < gridCols; c += stride) {
    const x = -STAGE_HALF_X + c * dx;
    positions.push(
      x, 0, -STAGE_HALF_Z, // bottom-left
      x, 0, -STAGE_HALF_Z, // bottom-right
      x, 0, -STAGE_HALF_Z, // top-left
      x, 0, -STAGE_HALF_Z  // top-right
    );
    localYs.push(0, 0, 1, 1);
    sides.push(-1, 1, -1, 1);
    indices.push(baseIdx, baseIdx + 1, baseIdx + 2, baseIdx + 2, baseIdx + 1, baseIdx + 3);
    baseIdx += 4;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aLocalY', new THREE.Float32BufferAttribute(localYs, 1));
  geometry.setAttribute('aSide', new THREE.Float32BufferAttribute(sides, 1));
  geometry.setIndex(indices);
  return geometry;
}

export class DualTerrainLayer {
  public readonly group = new THREE.Group();

  // CPU/GPU 共享的浮点环形高度历史纹理 (WAVE_COLS × WAVE_ROWS RGBA Float32)
  private readonly waveData: Float32Array;
  private readonly waveTex: THREE.DataTexture;

  // 慢速 AGC + 宽范围横向局部反差 + 正向频谱瞬态通量 + 音乐 RGBA 色彩通道缓冲
  private readonly rawNormCols = new Float32Array(WAVE_COLS);
  private readonly prefixSum = new Float32Array(WAVE_COLS + 1);
  private readonly prevNormCols = new Float32Array(WAVE_COLS);
  private readonly smoothFlux = new Float32Array(WAVE_COLS);
  private readonly targetCols = new Float32Array(WAVE_COLS);
  private readonly targetTransients = new Float32Array(WAVE_COLS);
  private readonly releaseCols = new Float32Array(WAVE_COLS);
  private readonly releaseTransients = new Float32Array(WAVE_COLS);
  private readonly smoothedCols = new Float32Array(WAVE_COLS);
  private readonly smoothedTransients = new Float32Array(WAVE_COLS);
  private readonly bassCols = new Float32Array(WAVE_COLS);
  private readonly midHighCols = new Float32Array(WAVE_COLS);
  private readonly kernelWeights = new Float32Array(13);
  private agcRef = 0.45;
  private colorHeightFloor = 0.04;
  private colorHeightCeil = 0.58;
  private prevRawBass = 0;
  private prevRawHigh = 0;
  private bassPulse = 0;
  private midEnergy = 0;
  private highSpark = 0;
  private rowDominantHue = 0.08;
  private huePhase = 0;
  private poolTime = 0;

  private readonly upperMaterial: THREE.ShaderMaterial;
  private readonly lowerMaterial: THREE.ShaderMaterial;
  private readonly filamentMaterial: THREE.ShaderMaterial;
  private readonly upperPoints: THREE.Points;
  private readonly lowerPoints: THREE.Points;
  private readonly filamentLines: THREE.Mesh;

  private geometry: THREE.BufferGeometry;
  private filamentGeometry: THREE.BufferGeometry;
  private currentDensity: DensityPreset;
  private headRow = 0;
  private scrollAccumulator = 0;
  private playEnvelope = 0;
  private currentScrollSpeed = 12;

  constructor(initialDensity: DensityPreset = 'medium') {
    this.waveData = new Float32Array(WAVE_COLS * WAVE_ROWS * 4);
    for (let i = 3; i < this.waveData.length; i += 4) {
      this.waveData[i] = 1.0;
    }

    const waveTex = new THREE.DataTexture(
      this.waveData,
      WAVE_COLS,
      WAVE_ROWS,
      THREE.RGBAFormat,
      THREE.FloatType
    );
    waveTex.magFilter = THREE.NearestFilter;
    waveTex.minFilter = THREE.NearestFilter;
    waveTex.wrapS = THREE.ClampToEdgeWrapping;
    waveTex.wrapT = THREE.ClampToEdgeWrapping;
    waveTex.generateMipmaps = false;
    waveTex.needsUpdate = true;
    this.waveTex = waveTex;

    const texSize = new THREE.Vector2(WAVE_COLS, WAVE_ROWS);
    const stageHalf = new THREE.Vector2(STAGE_HALF_X, STAGE_HALF_Z);

    // 上层细密波浪点阵
    this.upperMaterial = new THREE.ShaderMaterial({
      vertexShader: mountainVert,
      fragmentShader: mountainFrag,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uWaveTex: { value: waveTex },
        uTexSize: { value: texSize },
        uStageHalf: { value: stageHalf },
        uHeadRow: { value: 0 },
        uRowFrac: { value: 0 },
        uPeakScale: { value: 23 },
        uHeightFloor: { value: 0.04 },
        uHeightCeiling: { value: 0.58 },
        uUpperPointSize: { value: 2.15 },
        uPixelRatio: { value: 1 },
        uBokehRange: { value: new THREE.Vector2(22, 58) },
        uValleyColor: { value: new THREE.Color('#123a7a') },
        uSlopeColor: { value: new THREE.Color('#28cdd8') },
        uPeakColor: { value: new THREE.Color('#ffba52') },
        uRgbSaturation: { value: 1.25 },
        uMusicColorReact: { value: 1.15 },
        uColorFlowPhase: { value: 0 },
        uPoolIntensity: { value: 1.25 },
        uWaveColorPulse: { value: 1.15 },
        uBeatFlashGain: { value: 1.2 },
        uValleyDimming: { value: 0.72 },
        uBassPulse: { value: 0 },
        uMidEnergy: { value: 0 },
        uHighSpark: { value: 0 },
        uPoolTime: { value: 0 },
        uFogStart: { value: 118 },
        uFogDensity: { value: 0.0034 },
        uBloomThreshold: { value: 0.86 },
      },
    });

    // 下层淡色基准底面（低幅同频呼吸起伏，亮度硬隔离在 Bloom 阈值一半以下）
    this.lowerMaterial = new THREE.ShaderMaterial({
      vertexShader: datumVert,
      fragmentShader: datumFrag,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      uniforms: {
        uWaveTex: { value: waveTex },
        uTexSize: { value: texSize },
        uStageHalf: { value: stageHalf },
        uHeadRow: { value: 0 },
        uRowFrac: { value: 0 },
        uPeakScale: { value: 23 },
        uLayerVerticalGap: { value: 0.12 },
        uDatumMode: { value: 1.0 },
        uLowerWaveRatio: { value: 0.22 },
        uLowMidRms: { value: 0 },
        uTime: { value: 0 },
        uUpperPointSize: { value: 2.15 },
        uPixelRatio: { value: 1 },
        uBokehRange: { value: new THREE.Vector2(22, 54) },
        uDatumColor: { value: new THREE.Color('#72a0d0') },
        uValleyColor: { value: new THREE.Color('#123a7a') },
        uSlopeColor: { value: new THREE.Color('#28cdd8') },
        uPeakColor: { value: new THREE.Color('#ffba52') },
        uHeightFloor: { value: 0.04 },
        uHeightCeiling: { value: 0.58 },
        uRgbSaturation: { value: 1.25 },
        uMusicColorReact: { value: 1.15 },
        uColorFlowPhase: { value: 0 },
        uPoolIntensity: { value: 1.25 },
        uWaveColorPulse: { value: 1.15 },
        uBeatFlashGain: { value: 1.2 },
        uValleyDimming: { value: 0.72 },
        uBassPulse: { value: 0 },
        uMidEnergy: { value: 0 },
        uHighSpark: { value: 0 },
        uPoolTime: { value: 0 },
        uLowerOpacity: { value: 0.3 },
        uFogStart: { value: 118 },
        uFogDensity: { value: 0.0034 },
        uBloomThreshold: { value: 0.86 },
      },
    });

    // GPU 直采 uWaveTex 的面向相机极细激光丝（与上下层点阵 1:1 严丝合缝，1 次 Draw Call）
    this.filamentMaterial = new THREE.ShaderMaterial({
      vertexShader: spectrumLineVert,
      fragmentShader: spectrumLineFrag,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uWaveTex: { value: waveTex },
        uTexSize: { value: texSize },
        uStageHalf: { value: stageHalf },
        uHeadRow: { value: 0 },
        uPeakScale: { value: 17 },
        uLayerVerticalGap: { value: 0.12 },
        uDatumMode: { value: 1.0 },
        uLowerWaveRatio: { value: 0.22 },
        uLowMidRms: { value: 0 },
        uPlayEnvelope: { value: 0 },
        uTime: { value: 0 },
        uValleyColor: { value: new THREE.Color('#123a7a') },
        uSlopeColor: { value: new THREE.Color('#28cdd8') },
        uPeakColor: { value: new THREE.Color('#ffba52') },
        uRgbSaturation: { value: 1.25 },
        uMusicColorReact: { value: 1.15 },
        uColorFlowPhase: { value: 0 },
        uPoolIntensity: { value: 1.25 },
        uWaveColorPulse: { value: 1.15 },
        uBeatFlashGain: { value: 1.2 },
        uValleyDimming: { value: 0.72 },
        uBassPulse: { value: 0 },
        uMidEnergy: { value: 0 },
        uHighSpark: { value: 0 },
        uPoolTime: { value: 0 },
        uLineOpacity: { value: 0.85 },
        uLineGlow: { value: 1.4 },
        uFogStart: { value: 118 },
        uFogDensity: { value: 0.0034 },
        uBloomThreshold: { value: 0.86 },
      },
    });

    this.currentDensity = initialDensity;
    const grid = DENSITY_GRIDS[initialDensity];
    this.geometry = buildStageGridGeometry(grid.cols, grid.rows);
    this.filamentGeometry = buildFilamentGeometry(grid.cols);

    this.lowerPoints = new THREE.Points(this.geometry, this.lowerMaterial);
    this.lowerPoints.renderOrder = 1;
    this.lowerPoints.frustumCulled = false;

    this.upperPoints = new THREE.Points(this.geometry, this.upperMaterial);
    this.upperPoints.renderOrder = 2;
    this.upperPoints.frustumCulled = false;

    this.filamentLines = new THREE.Mesh(this.filamentGeometry, this.filamentMaterial);
    this.filamentLines.renderOrder = 3;
    this.filamentLines.frustumCulled = false;

    this.group.add(this.lowerPoints);
    this.group.add(this.upperPoints);
    this.group.add(this.filamentLines);
  }

  getWaveTexture(): THREE.DataTexture {
    return this.waveTex;
  }

  getHeadRow(): number {
    return this.headRow;
  }

  getRowFrac(): number {
    return this.scrollAccumulator;
  }

  getTexSize(): THREE.Vector2 {
    return this.upperMaterial.uniforms.uTexSize.value as THREE.Vector2;
  }

  /**
   * 按实时相机高度动态标定前景散景（Bokeh）视距区间，
   * 确保屏幕底部 15%~25% 的近景点始终能柔和放大成圆光斑。
   */
  setCameraAltitude(cameraY: number): void {
    const h = Math.max(8, cameraY);
    const near = Math.max(12, h * 1.45);
    const far = Math.max(54, h * 3.45);
    (this.upperMaterial.uniforms.uBokehRange.value as THREE.Vector2).set(near, far);
    (this.lowerMaterial.uniforms.uBokehRange.value as THREE.Vector2).set(near, far * 0.92);
  }

  setDensity(density: DensityPreset): void {
    if (density === this.currentDensity) return;
    this.currentDensity = density;
    const grid = DENSITY_GRIDS[density];

    const nextGeom = buildStageGridGeometry(grid.cols, grid.rows);
    this.upperPoints.geometry = nextGeom;
    this.lowerPoints.geometry = nextGeom;
    this.geometry.dispose();
    this.geometry = nextGeom;

    // 光丝与新网格列坐标保持 1:1 严格同源对齐
    const nextFilGeom = buildFilamentGeometry(grid.cols);
    this.filamentLines.geometry = nextFilGeom;
    this.filamentGeometry.dispose();
    this.filamentGeometry = nextFilGeom;
  }

  /**
   * 每帧推进：底噪扣除 + 局部均值凸显 + 反差扩张幂次 + 顶部柔和封顶 + 暂停缓释包络。
   */
  update(
    dt: number,
    elapsedTime: number,
    frame: AudioFrame,
    params: VisualTuningParams,
    pixelRatio: number
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0.016;
    const isPlaying = frame.isPlaying;

    // 1) 播放状态包络（恢复约 0.5s 起势，暂停/曲终约 1.5s 缓释）
    const envTarget = isPlaying ? 1.0 : 0.0;
    const envTau = isPlaying ? 0.17 : 0.52;
    this.playEnvelope += (envTarget - this.playEnvelope) * (1.0 - Math.exp(-safeDt / envTau));

    const bins = frame.bins;
    const floor = clamp(params.noiseFloor, 0, 0.75);
    const invFloorSpan = 1.0 / Math.max(0.05, 1.0 - floor);
    const gamma = clamp(params.contrastGamma, 1.0, 3.5);
    const fluxGain = Math.max(0, params.transientFlux);
    const localGain = Math.max(0, params.localContrast);

    // (A) 计算三段独立动态频带包络：Bass Beat / Mid Strings / High Brass Spark
    const binLen = bins.length;
    let bassSum = 0;
    const bassEnd = Math.min(24, binLen);
    for (let i = 0; i < bassEnd; i += 1) bassSum += bins[i];
    const rawBass = bassEnd > 0 ? bassSum / bassEnd : 0;

    let midSum = 0;
    const midStart = Math.min(28, binLen);
    const midEnd = Math.min(78, binLen);
    for (let i = midStart; i < midEnd; i += 1) midSum += bins[i];
    const rawMid = midEnd > midStart ? midSum / (midEnd - midStart) : 0;

    let highSum = 0;
    const highStart = Math.min(78, binLen);
    const highEnd = Math.min(120, binLen);
    for (let i = highStart; i < highEnd; i += 1) highSum += bins[i];
    const rawHigh = highEnd > highStart ? highSum / (highEnd - highStart) : 0;

    // 低频鼓点正向冲击 + 高频金属瞬态（快起缓落驱动游走彩色光域爆发）
    const bassOnset = Math.max(0, rawBass - this.prevRawBass) * 5.2;
    const highOnset = Math.max(0, rawHigh - this.prevRawHigh) * 4.6;
    this.prevRawBass = rawBass;
    this.prevRawHigh = rawHigh;

    const bassTarget = clamp((rawBass * 0.65 + bassOnset * 0.85) * this.playEnvelope, 0, 1.5);
    const midTarget = clamp(rawMid * 1.15 * this.playEnvelope, 0, 1.4);
    const highTarget = clamp((rawHigh * 0.72 + highOnset * 0.75) * this.playEnvelope, 0, 1.5);

    const pulseAttack = 1.0 - Math.exp(-safeDt * 24.0);
    this.bassPulse +=
      (bassTarget - this.bassPulse) *
      (bassTarget > this.bassPulse ? pulseAttack : 1.0 - Math.exp(-safeDt / 0.28));
    this.midEnergy +=
      (midTarget - this.midEnergy) *
      (midTarget > this.midEnergy ? 1.0 - Math.exp(-safeDt * 12.0) : 1.0 - Math.exp(-safeDt / 0.42));
    this.highSpark +=
      (highTarget - this.highSpark) *
      (highTarget > this.highSpark ? pulseAttack : 1.0 - Math.exp(-safeDt / 0.22));

    // 光域漂移时钟与乐句色相相位
    const flowMul = Math.max(0.05, params.colorFlowSpeed);
    this.poolTime += safeDt * (0.65 + flowMul * 0.75);
    this.huePhase +=
      safeDt * (0.04 * flowMul + (this.bassPulse * 0.08 + this.highSpark * 0.05) * this.playEnvelope);

    // 根据此刻主导频段选定本排色浪的霓虹主导色相（写入 RGBA.A 随波浪滚动）
    // 0.08=Emerald/Aqua, 0.38=Electric Blue/Violet, 0.74=Hot Magenta/Amber
    let targetHue = (0.38 + this.huePhase) % 1.0;
    if (this.bassPulse >= this.midEnergy * 0.92 && this.bassPulse >= this.highSpark * 0.9) {
      // 低频鼓点重音 → 炽热洋红 / 暖琥珀橙
      targetHue = 0.68 + Math.min(0.22, bassOnset * 0.22);
    } else if (this.midEnergy >= this.highSpark * 0.85) {
      // 中频弦乐/人声 → 翡翠青绿 / 冰青
      targetHue = 0.04 + (this.midEnergy % 0.14);
    } else {
      // 高频铜管/星芒 → 电光蓝紫
      targetHue = 0.32 + Math.min(0.16, this.highSpark * 0.14);
    }
    const hueLerp = 1.0 - Math.exp(-safeDt * 7.5);
    const hueDelta = targetHue - this.rowDominantHue;
    const wrappedDelta = ((hueDelta + 1.5) % 1.0) - 0.5;
    this.rowDominantHue = (this.rowDominantHue + wrappedDelta * hueLerp + 1.0) % 1.0;

    // 柔和折叠活跃频段铺满 100% X 全宽（彻底修复右侧高频静音导致的截断死平面）
    let framePeak = 0;
    for (let c = 0; c < WAVE_COLS; c += 1) {
      const u = c / (WAVE_COLS - 1);
      const t = u * 1.32;
      const folded = t <= 0.82 ? t : Math.max(0.18, 1.64 - t);
      const mainBin = sampleInterpolated(bins, folded);
      const crossU = (folded * 1.65 + 0.24) % 0.78;
      const crossBin = sampleInterpolated(bins, crossU);
      const rawEnergy = mainBin * 0.84 + crossBin * 0.16;
      this.rawNormCols[c] = rawEnergy;
      if (rawEnergy > framePeak) framePeak = rawEnergy;
    }

    // (B) 慢速自适应增益（AGC）：高潮上升快、安静回落慢，防止波形在高潮撞墙削平
    const peakFloor = 0.45;
    const agcTarget = Math.max(peakFloor, framePeak);
    const agcTau = agcTarget > this.agcRef ? 0.35 : 2.2;
    this.agcRef += (agcTarget - this.agcRef) * (1.0 - Math.exp(-safeDt / agcTau));
    const agcScale = 1.0 / Math.max(peakFloor, this.agcRef * 0.92);
    // 保留宏观响度差异：高潮活跃度明显强于安静前奏
    const loudnessDrive = clamp(framePeak / 0.46, 0.30, 1.38);

    // (C) 归一化并构建 O(N) 前缀和，用于快速计算 ±14 列宽范围横向均值
    this.prefixSum[0] = 0;
    for (let c = 0; c < WAVE_COLS; c += 1) {
      const norm = this.rawNormCols[c] * agcScale;
      this.rawNormCols[c] = norm;
      this.prefixSum[c + 1] = this.prefixSum[c] + norm;
    }

    const attackAlpha = 1.0 - Math.exp(-safeDt * 26.0);
    const fluxAttack = 1.0 - Math.exp(-safeDt * 28.0);
    const fluxDecay = Math.exp(-safeDt / 0.14);
    const playingDecay = Math.pow(clamp(params.spectrumReleaseDamping, 0.5, 0.99), safeDt * 60);
    const pausedDecay = Math.exp(-safeDt / 0.56);
    const wideHalf = 14;

    for (let c = 0; c < WAVE_COLS; c += 1) {
      const u = c / (WAVE_COLS - 1);
      const norm = this.rawNormCols[c];

      // 1) 基础频段高度（55%）：扣底噪 + 反差扩张幂次
      const denoised = Math.max(0, norm - floor) * invFloorSpan;
      const basePart = Math.pow(clamp(denoised, 0, 1.6), gamma);

      // 2) 横向局部反差（25%）：当前频段减去宽范围邻域均值，确保高潮乐器峰谷错落立体
      const wStart = Math.max(0, c - wideHalf);
      const wEnd = Math.min(WAVE_COLS, c + wideHalf + 1);
      const wideAvg = (this.prefixSum[wEnd] - this.prefixSum[wStart]) / Math.max(1, wEnd - wStart);
      const lateralPop = Math.max(0, norm - wideAvg * 0.9) * 1.9;

      // 3) 正向频谱瞬态通量 Spectral Flux（20%）：高潮鼓点、铜管强音持续雕刻鲜活起伏
      const fluxRaw = Math.max(0, norm - this.prevNormCols[c]) * 4.2;
      this.prevNormCols[c] = norm;
      if (fluxRaw > this.smoothFlux[c]) {
        this.smoothFlux[c] += (fluxRaw - this.smoothFlux[c]) * fluxAttack;
      } else {
        this.smoothFlux[c] *= fluxDecay;
      }

      const combined =
        (basePart * 0.55 + lateralPop * 0.25 * localGain + this.smoothFlux[c] * 0.2 * fluxGain) *
        loudnessDrive;

      // 仅在极端高潮顶部做柔和封顶保护，保留清晰立体的起伏山脊
      const shaped =
        combined <= 1.05 ? combined : 1.05 + 0.42 * Math.tanh((combined - 1.05) / 0.42);

      const microRidge =
        (Math.sin(c * 0.85 + elapsedTime * 6.5) * 0.016 +
          Math.cos(c * 1.65 - elapsedTime * 9.0) * 0.01) *
        shaped;

      // 静谧平滑微澜基准（仅 0.004~0.012，静止时双层点阵近乎纸薄贴合）
      const idleWave =
        0.004 +
        0.004 * (0.5 + 0.5 * Math.sin(u * Math.PI * 3.2 + elapsedTime * 0.45)) +
        0.003 * (0.5 + 0.5 * Math.cos(u * Math.PI * 6.4 - elapsedTime * 0.32));

      const musicTarget = Math.max(0, shaped + microRidge);
      const targetH = idleWave * (1 - this.playEnvelope) + musicTarget * this.playEnvelope;
      this.targetCols[c] = targetH;

      const curH = this.releaseCols[c];
      if (targetH > curH) {
        this.releaseCols[c] = curH + (targetH - curH) * attackAlpha;
      } else {
        const decay = isPlaying ? playingDecay : pausedDecay;
        this.releaseCols[c] = targetH + (curH - targetH) * decay;
      }

      const tRaw = (this.smoothFlux[c] * 0.72 + lateralPop * 0.35) * this.playEnvelope;
      this.targetTransients[c] = clamp(tRaw, 0, 1.0);
      const curT = this.releaseTransients[c];
      if (tRaw > curT) {
        this.releaseTransients[c] = curT + (tRaw - curT) * attackAlpha;
      } else {
        this.releaseTransients[c] = curT * (isPlaying ? playingDecay : pausedDecay);
      }

      // 填充每排随波滚动的色浪脉冲：G = 低频鼓点脉冲（拍间回落干净），B = 中高频瞬态亮度
      const bassRibbon = clamp(
        (this.bassPulse * 0.72 + this.smoothFlux[c] * (1.0 - u * 0.55) * 0.65) *
          this.playEnvelope,
        0,
        1.4
      );
      const midHighRibbon = clamp(
        (this.smoothFlux[c] * 0.78 + lateralPop * 0.42 + this.highSpark * u * 0.48) *
          this.playEnvelope,
        0,
        1.4
      );
      this.bassCols[c] = bassRibbon;
      this.midHighCols[c] = midHighRibbon;
    }

    // 2) 细小横向平滑核（保留清晰锐利的山脊层次）
    if (params.ridgeSmoothness <= 0.05) {
      this.smoothedCols.set(this.releaseCols);
      this.smoothedTransients.set(this.releaseTransients);
    } else {
      const sigma = Math.max(0.05, params.ridgeSmoothness * 0.8);
      const radius = Math.min(5, Math.max(1, Math.ceil(sigma * 2.1)));
      let weightSum = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const w = Math.exp(-(k * k) / (2 * sigma * sigma));
        this.kernelWeights[k + radius] = w;
        weightSum += w;
      }

      for (let c = 0; c < WAVE_COLS; c += 1) {
        let accH = 0;
        let accT = 0;
        for (let k = -radius; k <= radius; k += 1) {
          const idx = clamp(c + k, 0, WAVE_COLS - 1);
          const w = this.kernelWeights[k + radius];
          accH += this.releaseCols[idx] * w;
          accT += this.releaseTransients[idx] * w;
        }
        this.smoothedCols[c] = accH / weightSum;
        this.smoothedTransients[c] = accT / weightSum;
      }
    }

    // 动态波谷基线锚定 + 色阶天花板：确保副歌高潮时波谷依然沉在深色段、绝不整体抬升洗白
    let rowMinH = this.smoothedCols[0];
    let rowMaxH = 0;
    let rowSumH = 0;
    for (let c = 0; c < WAVE_COLS; c += 1) {
      const v = this.smoothedCols[c];
      if (v < rowMinH) rowMinH = v;
      if (v > rowMaxH) rowMaxH = v;
      rowSumH += v;
    }
    const rowAvgH = rowSumH / WAVE_COLS;
    const rowLowH = rowMinH + (rowAvgH - rowMinH) * 0.48;
    const floorTarget = clamp(rowLowH * 0.85, 0.0, 0.48);
    const floorTau = floorTarget > this.colorHeightFloor ? 0.75 : 2.2;
    this.colorHeightFloor +=
      (floorTarget - this.colorHeightFloor) * (1.0 - Math.exp(-safeDt / floorTau));

    const ceilTarget = clamp(
      Math.max(this.colorHeightFloor + 0.3, rowMaxH * 0.96),
      0.32,
      1.48
    );
    const ceilTau = ceilTarget > this.colorHeightCeil ? 0.45 : 3.0;
    this.colorHeightCeil +=
      (ceilTarget - this.colorHeightCeil) * (1.0 - Math.exp(-safeDt / ceilTau));

    // 3) 滚动速度惯性缓降
    const idleSpeed = Math.max(3.5, params.waveScrollSpeed * 0.22);
    const targetSpeed = isPlaying ? Math.max(1, params.waveScrollSpeed) : idleSpeed;
    const speedTau = isPlaying ? 0.18 : 0.52;
    this.currentScrollSpeed +=
      (targetSpeed - this.currentScrollSpeed) * (1.0 - Math.exp(-safeDt / speedTau));

    this.scrollAccumulator += safeDt * this.currentScrollSpeed;

    let commits = 0;
    while (this.scrollAccumulator >= 1.0 && commits < MAX_COMMITS_PER_FRAME) {
      this.headRow = (this.headRow + 1) % WAVE_ROWS;
      this.writeWaveRow(this.headRow);
      this.scrollAccumulator -= 1.0;
      commits += 1;
    }
    if (this.scrollAccumulator >= 1.0) {
      this.scrollAccumulator = 0.999;
    }

    const liveRow = (this.headRow + 1) % WAVE_ROWS;
    this.writeWaveRow(liveRow);
    this.waveTex.needsUpdate = true;

    this.filamentLines.visible = params.showSpectrumBars;

    // 4) 同步全部着色器 Uniforms（含延迟大气雾起点 uFogStart 与下层同步律动参数）
    const { palette } = params;
    const fogStart = params.sourceDistance * 1.18;
    const datumModeVal = params.datumMode === 'gentle-ripple' ? 1.0 : 0.0;

    const upperU = this.upperMaterial.uniforms;
    upperU.uHeadRow.value = this.headRow;
    upperU.uRowFrac.value = this.scrollAccumulator;
    upperU.uPeakScale.value = params.peakScale;
    upperU.uHeightFloor.value = this.colorHeightFloor;
    upperU.uHeightCeiling.value = this.colorHeightCeil;
    upperU.uUpperPointSize.value = params.upperPointSize;
    upperU.uPixelRatio.value = pixelRatio;
    upperU.uRgbSaturation.value = params.rgbSaturation;
    upperU.uMusicColorReact.value = params.musicColorReact;
    upperU.uColorFlowPhase.value = this.huePhase;
    upperU.uPoolIntensity.value = params.poolIntensity;
    upperU.uWaveColorPulse.value = params.waveColorPulse;
    upperU.uBeatFlashGain.value = params.beatFlashGain;
    upperU.uValleyDimming.value = params.valleyDimming;
    upperU.uBassPulse.value = this.bassPulse;
    upperU.uMidEnergy.value = this.midEnergy;
    upperU.uHighSpark.value = this.highSpark;
    upperU.uPoolTime.value = this.poolTime;
    upperU.uFogStart.value = fogStart;
    upperU.uFogDensity.value = params.fogDensity;
    upperU.uBloomThreshold.value = params.bloomThreshold;
    (upperU.uValleyColor.value as THREE.Color).set(palette.valleyColor);
    (upperU.uSlopeColor.value as THREE.Color).set(palette.slopeColor);
    (upperU.uPeakColor.value as THREE.Color).set(palette.peakColor);

    const lowerU = this.lowerMaterial.uniforms;
    lowerU.uHeadRow.value = this.headRow;
    lowerU.uRowFrac.value = this.scrollAccumulator;
    lowerU.uPeakScale.value = params.peakScale;
    lowerU.uLayerVerticalGap.value = params.layerVerticalGap;
    lowerU.uDatumMode.value = datumModeVal;
    lowerU.uLowerWaveRatio.value = params.lowerWaveRatio;
    lowerU.uLowMidRms.value = frame.lowMidRms * this.playEnvelope;
    lowerU.uTime.value = elapsedTime;
    lowerU.uUpperPointSize.value = params.upperPointSize;
    lowerU.uPixelRatio.value = pixelRatio;
    lowerU.uRgbSaturation.value = params.rgbSaturation;
    lowerU.uMusicColorReact.value = params.musicColorReact;
    lowerU.uColorFlowPhase.value = this.huePhase;
    lowerU.uPoolIntensity.value = params.poolIntensity;
    lowerU.uWaveColorPulse.value = params.waveColorPulse;
    lowerU.uBeatFlashGain.value = params.beatFlashGain;
    lowerU.uValleyDimming.value = params.valleyDimming;
    lowerU.uBassPulse.value = this.bassPulse;
    lowerU.uMidEnergy.value = this.midEnergy;
    lowerU.uHighSpark.value = this.highSpark;
    lowerU.uPoolTime.value = this.poolTime;
    lowerU.uLowerOpacity.value = params.lowerOpacity;
    lowerU.uFogStart.value = fogStart;
    lowerU.uFogDensity.value = params.fogDensity;
    lowerU.uBloomThreshold.value = params.bloomThreshold;
    lowerU.uHeightFloor.value = this.colorHeightFloor;
    lowerU.uHeightCeiling.value = this.colorHeightCeil;
    (lowerU.uDatumColor.value as THREE.Color).set(palette.datumColor);
    (lowerU.uValleyColor.value as THREE.Color).set(palette.valleyColor);
    (lowerU.uSlopeColor.value as THREE.Color).set(palette.slopeColor);
    (lowerU.uPeakColor.value as THREE.Color).set(palette.peakColor);

    const filU = this.filamentMaterial.uniforms;
    filU.uHeadRow.value = this.headRow;
    filU.uPeakScale.value = params.peakScale;
    filU.uLayerVerticalGap.value = params.layerVerticalGap;
    filU.uDatumMode.value = datumModeVal;
    filU.uLowerWaveRatio.value = params.lowerWaveRatio;
    filU.uLowMidRms.value = frame.lowMidRms * this.playEnvelope;
    filU.uPlayEnvelope.value = this.playEnvelope;
    filU.uTime.value = elapsedTime;
    filU.uRgbSaturation.value = params.rgbSaturation;
    filU.uMusicColorReact.value = params.musicColorReact;
    filU.uColorFlowPhase.value = this.huePhase;
    filU.uPoolIntensity.value = params.poolIntensity;
    filU.uWaveColorPulse.value = params.waveColorPulse;
    filU.uBeatFlashGain.value = params.beatFlashGain;
    filU.uValleyDimming.value = params.valleyDimming;
    filU.uBassPulse.value = this.bassPulse;
    filU.uMidEnergy.value = this.midEnergy;
    filU.uHighSpark.value = this.highSpark;
    filU.uPoolTime.value = this.poolTime;
    filU.uLineOpacity.value = params.spectrumLineOpacity;
    filU.uLineGlow.value = params.spectrumLineGlow;
    filU.uFogStart.value = fogStart;
    filU.uFogDensity.value = params.fogDensity;
    filU.uBloomThreshold.value = params.bloomThreshold;
    (filU.uValleyColor.value as THREE.Color).set(palette.valleyColor);
    (filU.uSlopeColor.value as THREE.Color).set(palette.slopeColor);
    (filU.uPeakColor.value as THREE.Color).set(palette.peakColor);
  }

  private writeWaveRow(rowIndex: number): void {
    const base = rowIndex * WAVE_COLS * 4;
    const data = this.waveData;
    const rowHue = this.rowDominantHue;
    for (let c = 0; c < WAVE_COLS; c += 1) {
      const offset = base + c * 4;
      data[offset] = this.smoothedCols[c]; // R: 平滑高度
      data[offset + 1] = this.bassCols[c]; // G: 低频节拍脉冲
      data[offset + 2] = this.midHighCols[c]; // B: 中高频瞬态亮度
      data[offset + 3] = rowHue; // A: 当前排瞬态主导色相 [0, 1)
    }
  }

  sampleMaxWaveHeightNear(
    worldX: number,
    worldZ: number,
    radius: number,
    peakScale: number
  ): number {
    const minXNorm = clamp((worldX - radius + STAGE_HALF_X) / (2 * STAGE_HALF_X), 0, 1);
    const maxXNorm = clamp((worldX + radius + STAGE_HALF_X) / (2 * STAGE_HALF_X), 0, 1);
    const minZNorm = clamp((worldZ - radius + STAGE_HALF_Z) / (2 * STAGE_HALF_Z), 0, 1);
    const maxZNorm = clamp((worldZ + radius + STAGE_HALF_Z) / (2 * STAGE_HALF_Z), 0, 1);

    const maxAge = WAVE_ROWS - 3;
    const minCol = Math.max(0, Math.floor(minXNorm * (WAVE_COLS - 1)));
    const maxCol = Math.min(WAVE_COLS - 1, Math.ceil(maxXNorm * (WAVE_COLS - 1)));
    const minAge = Math.max(0, Math.floor(minZNorm * maxAge) - 1);
    const maxAgeIdx = Math.min(maxAge, Math.ceil(maxZNorm * maxAge) + 1);

    let maxH = 0;
    const data = this.waveData;

    for (let age = minAge; age <= maxAgeIdx; age += 2) {
      const wrappedRow = ((this.headRow - age) % WAVE_ROWS + WAVE_ROWS) % WAVE_ROWS;
      const rowOffset = wrappedRow * WAVE_COLS * 4;
      for (let col = minCol; col <= maxCol; col += 2) {
        const h = data[rowOffset + col * 4];
        if (h > maxH) {
          maxH = h;
        }
      }
    }

    return Math.max(0, maxH * peakScale);
  }

  dispose(): void {
    this.geometry.dispose();
    this.upperMaterial.dispose();
    this.lowerMaterial.dispose();
    this.filamentGeometry.dispose();
    this.filamentMaterial.dispose();
    this.waveTex.dispose();
  }
}
