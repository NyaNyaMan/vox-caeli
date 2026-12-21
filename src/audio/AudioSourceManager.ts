import type { AudioFrame, AudioSourceProvider } from '../types/audio';

export const AUDIO_BAND_COUNT = 128;

const ATTACK_LERP = 0.62;
const RMS_ATTACK_LERP = 0.36;
const MAX_SAMPLE_STEP_SEC = 0.25;

const SUB_BASS_BAND_COUNT = 26; // 约 32Hz ~ 105Hz
const CHOIR_BAND_START = 62; // 约 600Hz
const CHOIR_BAND_END = 104; // 约 4500Hz
const KICK_COOLDOWN_SEC = 0.33;

export function createEmptyAudioFrame(): AudioFrame {
  return {
    bins: new Float32Array(AUDIO_BAND_COUNT),
    smoothEnvelope: new Float32Array(AUDIO_BAND_COUNT),
    transients: new Float32Array(AUDIO_BAND_COUNT),
    waveform: new Float32Array(AUDIO_BAND_COUNT),
    lowMidRms: 0,
    energy: 0,
    peak: 0,
    kickImpulse: 0,
    choirSwell: 0,
    isPlaying: false,
    timestamp: 0
  };
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * 统一音频源调度器：拉取原始帧并执行帧率无关的非对称时间阻尼。
 * 输出帧的 bins / smoothEnvelope / transients / waveform 长度均为 128。
 */
export class AudioSourceManager {
  private provider: AudioSourceProvider | null = null;
  private readonly rawFrame: AudioFrame = createEmptyAudioFrame();
  private readonly frame: AudioFrame = createEmptyAudioFrame();
  private readonly prevSmooth = new Float32Array(AUDIO_BAND_COUNT);
  private readonly prevSubBins = new Float32Array(SUB_BASS_BAND_COUNT);
  private smoothRms = 0;
  private subShortAvg = 0;
  private subFluxAvg = 0;
  private kickCooldownSec = 0;
  private smoothChoir = 0;
  private disposed = false;

  getProvider(): AudioSourceProvider | null {
    return this.provider;
  }

  createEmptyFrame(): AudioFrame {
    return createEmptyAudioFrame();
  }

  async setProvider(provider: AudioSourceProvider | null): Promise<void> {
    if (provider === this.provider) return;
    const previous = this.provider;
    this.provider = provider;
    if (previous) {
      try {
        await previous.deactivate();
      } catch {
        // 切换音源时忽略停用异常
      }
    }
    if (provider) {
      try {
        await provider.activate();
      } catch {
        // 激活失败时保留 provider，帧数据按静音衰减
      }
    }
  }

  update(dt: number, sensitivity: number, releaseDamping: number): AudioFrame {
    const frame = this.frame;
    const raw = this.rawFrame;

    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, MAX_SAMPLE_STEP_SEC) : 0;
    const steps = safeDt * 60;

    const release = clamp(Number.isFinite(releaseDamping) ? releaseDamping : 0.88, 0.01, 0.999);
    const attackFactor = 1 - Math.pow(1 - ATTACK_LERP, steps);
    const releaseFactor = Math.pow(release, steps);
    const rmsAttackFactor = 1 - Math.pow(1 - RMS_ATTACK_LERP, steps);
    const gain = Number.isFinite(sensitivity) ? Math.max(sensitivity, 0) : 1;

    let hasData = false;
    if (this.provider && !this.disposed) {
      hasData = this.provider.getLatestFrame(raw);
    }
    if (!hasData) {
      raw.bins.fill(0);
      raw.waveform.fill(0);
      raw.lowMidRms = 0;
      raw.energy = 0;
      raw.peak = 0;
    }

    const bins = frame.bins;
    const envelope = frame.smoothEnvelope;
    const transients = frame.transients;
    const rawBins = raw.bins;
    const prevSmooth = this.prevSmooth;

    // 1) 非对称时间阻尼：上升沿快速咬合，下降沿按 releaseDamping 指数舒缓回落
    for (let i = 0; i < AUDIO_BAND_COUNT; i += 1) {
      const target = clamp(rawBins[i] * gain, 0, 2.5);
      const current = bins[i];
      if (target > current) {
        bins[i] = current + (target - current) * attackFactor;
      } else {
        bins[i] = Math.max(target, current * releaseFactor);
      }
    }

    // 2) 3-tap 空间平滑包络（0.22 / 0.56 / 0.22）与瞬态冲击量
    for (let i = 0; i < AUDIO_BAND_COUNT; i += 1) {
      const left = bins[Math.max(i - 1, 0)];
      const center = bins[i];
      const right = bins[Math.min(i + 1, AUDIO_BAND_COUNT - 1)];
      const env = left * 0.22 + center * 0.56 + right * 0.22;
      envelope[i] = env;

      const target = clamp(rawBins[i] * gain, 0, 2.5);
      transients[i] = Math.max(0, target - prevSmooth[i]) * 1.4;
      prevSmooth[i] = env;
    }

    // 3) lowMidRms 非对称平滑（稳定驱动相机巡航速度与 FOV）
    const rmsTarget = clamp(hasData ? raw.lowMidRms * gain : 0, 0, 2.0);
    if (rmsTarget > this.smoothRms) {
      this.smoothRms += (rmsTarget - this.smoothRms) * rmsAttackFactor;
    } else {
      this.smoothRms = Math.max(rmsTarget, this.smoothRms * releaseFactor);
    }

    frame.lowMidRms = this.smoothRms;
    frame.energy = clamp(hasData ? raw.energy * gain : 0, 0, 2.0);
    frame.peak = clamp(hasData ? raw.peak * gain : 0, 0, 2.0);
    frame.isPlaying = hasData ? raw.isPlaying : false;

    // 3.5) 双路专用特征信号（不改动现有山峰高度 bins / envelope / transients）
    const activePlaying = hasData && raw.isPlaying;
    this.kickCooldownSec = Math.max(0, this.kickCooldownSec - safeDt);

    if (activePlaying) {
      // (a) 底鼓/定音鼓重击瞬态（30Hz ~ 105Hz）：正向瞬态通量 + 相对短时均值的超额峰值
      let subSqAcc = 0;
      let subFluxAcc = 0;
      for (let i = 0; i < SUB_BASS_BAND_COUNT; i += 1) {
        const cur = clamp(rawBins[i] * gain, 0, 2.0);
        subSqAcc += cur * cur;
        const delta = cur - this.prevSubBins[i];
        if (delta > 0) {
          subFluxAcc += delta;
        }
        this.prevSubBins[i] = cur;
      }
      const subBass = Math.sqrt(subSqAcc / SUB_BASS_BAND_COUNT);
      const subFlux = subFluxAcc / SUB_BASS_BAND_COUNT;
      const subExcess = Math.max(0, subBass - this.subShortAvg);
      const onset = subFlux * 2.4 + subExcess * 1.45;
      const threshold = Math.max(0.145, this.subFluxAvg * 2.45 + 0.085);

      const avgAlpha = 1 - Math.exp(-safeDt / 0.28);
      const fluxAvgAlpha = 1 - Math.exp(-safeDt / 0.45);
      this.subShortAvg += (subBass - this.subShortAvg) * avgAlpha;
      this.subFluxAvg += (subFlux - this.subFluxAvg) * fluxAvgAlpha;

      if (subBass > 0.34 && onset > threshold && this.kickCooldownSec <= 0) {
        frame.kickImpulse = clamp(
          (onset - threshold * 0.72) / Math.max(0.18, threshold * 1.15),
          0.25,
          1.0
        );
        this.kickCooldownSec = KICK_COOLDOWN_SEC;
      } else {
        frame.kickImpulse = 0;
      }
    } else {
      const idleDecay = Math.exp(-safeDt / 0.25);
      this.subShortAvg *= idleDecay;
      this.subFluxAvg *= idleDecay;
      for (let i = 0; i < SUB_BASS_BAND_COUNT; i += 1) {
        this.prevSubBins[i] *= idleDecay;
      }
      frame.kickImpulse = 0;
    }

    // (b) 人声/合唱/弦乐高音包络（600Hz ~ 4500Hz）：非对称舒缓包络（上升 0.35s / 回落 1.25s）
    let choirTarget = 0;
    if (activePlaying) {
      let choirSqAcc = 0;
      const choirCount = CHOIR_BAND_END - CHOIR_BAND_START + 1;
      for (let i = CHOIR_BAND_START; i <= CHOIR_BAND_END; i += 1) {
        const v = clamp(rawBins[i] * gain, 0, 2.0);
        choirSqAcc += v * v;
      }
      const choirRms = Math.sqrt(choirSqAcc / choirCount);
      choirTarget = Math.pow(clamp((choirRms - 0.22) / 0.62, 0, 1), 1.15);
    }
    const choirTau = choirTarget > this.smoothChoir ? 0.35 : 1.25;
    this.smoothChoir += (choirTarget - this.smoothChoir) * (1 - Math.exp(-safeDt / choirTau));
    if (this.smoothChoir < 1e-4) {
      this.smoothChoir = 0;
    }
    frame.choirSwell = clamp(this.smoothChoir, 0, 1);

    // 4) 波形：有数据时直接拷贝，空闲时沿阻尼柔和归零，避免画面生硬跳变
    if (hasData) {
      frame.waveform.set(raw.waveform);
    } else {
      const waveform = frame.waveform;
      for (let i = 0; i < AUDIO_BAND_COUNT; i += 1) {
        const decayed = waveform[i] * releaseFactor;
        waveform[i] = Math.abs(decayed) < 1e-5 ? 0 : decayed;
      }
    }

    frame.timestamp = hasData ? raw.timestamp : performance.now();

    return frame;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const provider = this.provider;
    this.provider = null;
    if (provider) {
      try {
        provider.dispose();
      } catch {
        // 忽略销毁异常
      }
    }
  }
}
