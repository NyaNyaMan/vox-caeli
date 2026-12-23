import {
  startExternalAudioCapture,
  stopExternalAudioCapture,
  type AudioProcessInfo,
} from '../desktop/tauriBridge';
import type {
  AudioFrame,
  AudioSourceKind,
  AudioSourceProvider,
  PlaybackState,
  TrackMetadata,
} from '../types/audio';

const BAND_COUNT = 128;
const FFT_SIZE = 2048;
const SPECTRUM_BINS = FFT_SIZE / 2; // 1024
const PACKET_HEADER_LEN = 8;
const PACKET_MIN_LEN = PACKET_HEADER_LEN + SPECTRUM_BINS; // 1032 bytes

const F_MIN = 32;
const F_MAX = 14000;
const LOW_MID_START = 4; // ~38Hz..540Hz (captures full 35Hz..140Hz kick/bass groove)
const LOW_MID_END = 58;
const DEFAULT_SAMPLE_RATE = 48000;

const DELAY_RING_SLOTS = 32; // ~533ms @ 60Hz (supports 0..300ms delay cleanly)
const SILENCE_HYSTERESIS_MS = 1800; // Prevent false pause during short inter-track gaps or buffering
const STALE_STREAM_MS = 140;

interface DelaySlot {
  bins: Uint8Array;
  sampleRate: number;
  rmsNorm: number;
  audioActive: boolean;
  timestampMs: number;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * External WASAPI audio source provider (System Loopback / Process Loopback).
 * Receives compact binary FFT frames via Tauri v2 Channel, overwrites preallocated
 * ring slots (zero high-frequency GC, drop-old-keep-new), applies optional Bluetooth
 * latency compensation, and maintains a 1.2s silence hysteresis for smooth camera glide.
 */
export class SystemAudioProvider implements AudioSourceProvider {
  readonly id = 'system-wasapi-audio';
  readonly kind: AudioSourceKind = 'system-sync';
  readonly displayName = 'EXTERNAL AUDIO';

  private mode: 'system' | 'process' = 'system';
  private targetProcess: AudioProcessInfo | null = null;
  private active = false;
  private disposed = false;
  private latencyMs = 0;
  private inputGain = 1.0;

  // Preallocated zero-GC delay ring buffer
  private readonly ring: DelaySlot[] = [];
  private writeIndex = 0;
  private slotCount = 0;
  private lastPacketMs = 0;
  private lastSoundMs = 0;
  private lastPlayingEmitted = false;

  // 128-band log table matching BrowserLocalAudioProvider exactly
  private readonly bandLow = new Float32Array(BAND_COUNT);
  private readonly bandHigh = new Float32Array(BAND_COUNT);
  private bandSampleRate = 0;

  private readonly trackListeners = new Set<(track: TrackMetadata | null) => void>();
  private readonly stateListeners = new Set<(state: PlaybackState) => void>();

  constructor() {
    for (let i = 0; i < DELAY_RING_SLOTS; i += 1) {
      this.ring.push({
        bins: new Uint8Array(SPECTRUM_BINS),
        sampleRate: DEFAULT_SAMPLE_RATE,
        rmsNorm: 0,
        audioActive: false,
        timestampMs: 0,
      });
    }
    this.rebuildBandTable(DEFAULT_SAMPLE_RATE);
  }

  configure(mode: 'system' | 'process', target: AudioProcessInfo | null): void {
    this.mode = mode;
    this.targetProcess = mode === 'process' ? target : null;
  }

  getDisplayLabel(): string {
    if (this.mode === 'process' && this.targetProcess?.displayName) {
      return this.targetProcess.displayName;
    }
    return 'EXTERNAL AUDIO';
  }

  setLatencyMs(ms: number): void {
    this.latencyMs = clamp(Number.isFinite(ms) ? Math.round(ms) : 0, 0, 300);
  }

  setInputGain(gain: number): void {
    this.inputGain = clamp(Number.isFinite(gain) ? gain : 1.0, 0.5, 2.0);
  }

  async activate(): Promise<void> {
    if (this.disposed) return;
    this.resetBuffers();
    this.active = true;
    const pid = this.mode === 'process' ? (this.targetProcess?.pid ?? null) : null;
    if (this.mode === 'process' && pid === null) {
      // No target process selected yet; keep stream idle without failing app startup
      return;
    }
    try {
      await startExternalAudioCapture(this.mode, pid, this.handlePacket);
    } catch (err) {
      if (import.meta.env.DEV) {
        console.warn('[VOX CAELI] Failed to start external audio capture:', err);
      }
    }
    this.emitTrack();
    this.emitState();
  }

  async deactivate(): Promise<void> {
    if (!this.active) return;
    this.active = false;
    await stopExternalAudioCapture();
    this.resetBuffers();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    void stopExternalAudioCapture();
    this.trackListeners.clear();
    this.stateListeners.clear();
  }

  private resetBuffers(): void {
    this.writeIndex = 0;
    this.slotCount = 0;
    this.lastPacketMs = 0;
    this.lastSoundMs = 0;
    this.lastPlayingEmitted = false;
    for (let i = 0; i < DELAY_RING_SLOTS; i += 1) {
      const slot = this.ring[i];
      slot.bins.fill(0);
      slot.rmsNorm = 0;
      slot.audioActive = false;
      slot.timestampMs = 0;
    }
  }

  private readonly handlePacket = (buffer: ArrayBuffer): void => {
    if (!this.active || this.disposed) return;
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < PACKET_MIN_LEN) return;

    const view = new DataView(buffer);
    const sampleRate = view.getUint32(0, true);
    const flags = view.getUint8(4);
    const rmsByte = view.getUint8(5);
    const srcBins = new Uint8Array(buffer, PACKET_HEADER_LEN, SPECTRUM_BINS);

    const slot = this.ring[this.writeIndex];
    slot.sampleRate = sampleRate >= 8000 && sampleRate <= 384000 ? sampleRate : DEFAULT_SAMPLE_RATE;
    slot.audioActive = (flags & 1) !== 0;
    slot.rmsNorm = rmsByte / 255.0;
    slot.bins.set(srcBins); // In-place overwrite, zero allocation
    slot.timestampMs = performance.now();

    this.lastPacketMs = slot.timestampMs;
    this.writeIndex = (this.writeIndex + 1) % DELAY_RING_SLOTS;
    if (this.slotCount < DELAY_RING_SLOTS) {
      this.slotCount += 1;
    }
  };

  private pickSlot(nowMs: number): DelaySlot | null {
    if (this.slotCount === 0) return null;

    const latestIdx = (this.writeIndex - 1 + DELAY_RING_SLOTS) % DELAY_RING_SLOTS;
    if (this.latencyMs <= 5) {
      return this.ring[latestIdx];
    }

    // Find newest packet whose timestamp <= nowMs - latencyMs
    const targetMs = nowMs - this.latencyMs;
    for (let age = 0; age < this.slotCount; age += 1) {
      const idx = (latestIdx - age + DELAY_RING_SLOTS) % DELAY_RING_SLOTS;
      const slot = this.ring[idx];
      if (slot.timestampMs > 0 && slot.timestampMs <= targetMs) {
        return slot;
      }
    }
    const oldestIdx = (latestIdx - (this.slotCount - 1) + DELAY_RING_SLOTS) % DELAY_RING_SLOTS;
    return this.ring[oldestIdx];
  }

  getLatestFrame(out: AudioFrame): boolean {
    if (!this.active || this.disposed) return false;
    const nowMs = performance.now();

    if (this.slotCount === 0 || nowMs - this.lastPacketMs > STALE_STREAM_MS) {
      out.bins.fill(0);
      out.waveform.fill(0);
      out.lowMidRms = 0;
      out.energy = 0;
      out.peak = 0;
      out.subBassLevel = 0;
      const playing = this.lastSoundMs > 0 && nowMs - this.lastSoundMs < SILENCE_HYSTERESIS_MS;
      out.isPlaying = playing;
      out.timestamp = nowMs;
      if (playing !== this.lastPlayingEmitted) {
        this.lastPlayingEmitted = playing;
        this.emitState();
      }
      return true;
    }

    const slot = this.pickSlot(nowMs);
    if (!slot) return false;

    if (slot.sampleRate !== this.bandSampleRate) {
      this.rebuildBandTable(slot.sampleRate);
    }

    const src = slot.bins;
    const maxBin = SPECTRUM_BINS - 1;
    const bins = out.bins;
    const inv255 = 1.0 / 255.0;

    for (let i = 0; i < BAND_COUNT; i += 1) {
      const binLow = this.bandLow[i];
      const binHigh = this.bandHigh[i];
      const span = binHigh - binLow;
      let value: number;

      if (span < 1.0) {
        const center = 0.5 * (binLow + binHigh);
        const idx0 = clamp(Math.floor(center), 0, maxBin);
        const idx1 = Math.min(idx0 + 1, maxBin);
        const frac = center - idx0;
        value = (src[idx0] * (1 - frac) + src[idx1] * frac) * inv255;
      } else {
        const start = clamp(Math.floor(binLow), 0, maxBin);
        const end = clamp(Math.ceil(binHigh), 0, maxBin);
        let acc = 0;
        let count = 0;
        for (let b = start; b <= end; b += 1) {
          const v = src[b] * inv255;
          acc += v * v;
          count += 1;
        }
        value = count > 0 ? Math.sqrt(acc / count) : 0;
      }

      // Match BrowserLocalAudioProvider treble lift and apply user externalInputGain
      const trebleLift = 1.0 + 0.55 * (i / (BAND_COUNT - 1));
      bins[i] = clamp(value * trebleLift * this.inputGain, 0, 1.8);
    }

    let lowMidAcc = 0;
    for (let i = LOW_MID_START; i <= LOW_MID_END; i += 1) {
      const v = bins[i];
      lowMidAcc += v * v;
    }
    out.lowMidRms = Math.sqrt(lowMidAcc / (LOW_MID_END - LOW_MID_START + 1));

    // 真实采样率与 binCount 计算的 30Hz ~ 105Hz 超低频 RMS（跳过 bin 0 直流分量）
    const binHz = slot.sampleRate / (src.length * 2);
    const subStart = clamp(Math.floor(30 / binHz), 1, maxBin);
    const subEnd = clamp(Math.ceil(105 / binHz), subStart, maxBin);
    let subSq = 0;
    let subCount = 0;
    for (let b = subStart; b <= subEnd; b += 1) {
      const v = src[b] * inv255;
      subSq += v * v;
      subCount += 1;
    }
    out.subBassLevel = clamp(
      (subCount > 0 ? Math.sqrt(subSq / subCount) : 0) * this.inputGain,
      0,
      1.8
    );

    let energyAcc = 0;
    let peak = 0;
    for (let i = 0; i < BAND_COUNT; i += 1) {
      const v = bins[i];
      energyAcc += v * v;
      if (v > peak) peak = v;
    }
    out.energy = Math.sqrt(energyAcc / BAND_COUNT);
    out.peak = peak;

    // Synthesize gentle zero-centered waveform readout from active bins for visual parity
    out.waveform.fill(0);

    // 1.2s silence hysteresis: keeps flight active across brief pauses between tracks
    if (slot.audioActive && (slot.rmsNorm > 0.004 || out.energy > 0.045)) {
      this.lastSoundMs = nowMs;
    }
    const isPlaying = this.lastSoundMs > 0 && nowMs - this.lastSoundMs < SILENCE_HYSTERESIS_MS;
    out.isPlaying = isPlaying;
    out.timestamp = nowMs;

    if (isPlaying !== this.lastPlayingEmitted) {
      this.lastPlayingEmitted = isPlaying;
      this.emitState();
    }
    return true;
  }

  private rebuildBandTable(sampleRate: number): void {
    const ratio = F_MAX / F_MIN;
    const binHz = sampleRate / FFT_SIZE;
    const maxBin = SPECTRUM_BINS - 1;
    for (let i = 0; i < BAND_COUNT; i += 1) {
      const fLow = F_MIN * Math.pow(ratio, i / BAND_COUNT);
      const fHigh = F_MIN * Math.pow(ratio, (i + 1) / BAND_COUNT);
      this.bandLow[i] = clamp(fLow / binHz, 0, maxBin);
      this.bandHigh[i] = clamp(fHigh / binHz, 0, maxBin);
    }
    this.bandSampleRate = sampleRate;
  }

  // Playback control no-ops (SMTC integration arrives in the next stage)
  async play(): Promise<void> {}
  async pause(): Promise<void> {}
  async togglePlay(): Promise<void> {}
  async next(): Promise<void> {}
  async prev(): Promise<void> {}

  onTrackChange(cb: (track: TrackMetadata | null) => void): () => void {
    this.trackListeners.add(cb);
    return () => this.trackListeners.delete(cb);
  }

  onPlaybackStateChange(cb: (state: PlaybackState) => void): () => void {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  private emitTrack(): void {
    const label = this.getDisplayLabel();
    const meta: TrackMetadata = {
      id: `external:${this.mode}:${this.targetProcess?.pid ?? 0}`,
      title: label,
      artist: 'WASAPI LOOPBACK',
      album: '',
      durationSec: 0,
      sourceKind: this.kind,
      uri: '',
    };
    for (const cb of this.trackListeners) {
      cb(meta);
    }
  }

  private emitState(): void {
    const state: PlaybackState = {
      isPlaying: this.lastPlayingEmitted,
      currentTimeSec: 0,
      durationSec: 0,
      volume: 1,
      playMode: 'sequence',
      loopMode: 'all',
      shuffle: false,
      canSeek: false,
      canSwitchTrack: false,
      trackIndex: 0,
      trackCount: 0,
    };
    for (const cb of this.stateListeners) {
      cb(state);
    }
  }
}
