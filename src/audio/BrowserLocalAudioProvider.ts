import type {
  AudioFrame,
  AudioSourceKind,
  AudioSourceProvider,
  LoopMode,
  PlayMode,
  PlaybackState,
  TrackMetadata
} from '../types/audio';
import {
  DEFAULT_WAVEFORM_BARS,
  decodeTrackWaveform,
  decodeTrackWaveformFromUri,
} from './waveformDecoder';
import { toStreamableUri, type PersistedLibraryState, type ScannedTrack } from '../desktop/tauriBridge';

const SUPPORTED_EXTENSIONS = new Set(['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac']);

const BAND_COUNT = 128;
const FFT_SIZE = 2048;
const F_MIN = 32;
const F_MAX = 14000;
const LOW_MID_START = 8;
const LOW_MID_END = 58;
const DEFAULT_SAMPLE_RATE = 48000;
const MIN_DECIBELS = -90;
const MAX_DECIBELS = -6;
const DB_RANGE = MAX_DECIBELS - MIN_DECIBELS;

type TrackListener = (track: TrackMetadata | null) => void;
type PlaybackStateListener = (state: PlaybackState) => void;
type WaveformListener = (trackId: string, peaks: Float32Array) => void;

interface ParsedName {
  title: string;
  artist: string;
}

function parseFileName(fileName: string): ParsedName {
  const dot = fileName.lastIndexOf('.');
  const stem = (dot > 0 ? fileName.slice(0, dot) : fileName).trim();
  const separator = stem.indexOf(' - ');
  if (separator > 0) {
    const artist = stem.slice(0, separator).trim();
    const title = stem.slice(separator + 3).trim();
    if (artist.length > 0 && title.length > 0) {
      return { artist, title };
    }
  }
  return { title: stem.length > 0 ? stem : fileName, artist: 'LOCAL AUDIO' };
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function getAudioContextConstructor(): typeof AudioContext | null {
  const audioWindow = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return audioWindow.AudioContext ?? audioWindow.webkitAudioContext ?? null;
}

/**
 * 浏览器本地文件音源（拖拽 / 文件选择器）。
 * 通过单个 <audio> 元素 + Web Audio AnalyserNode 输出 128 段对数频谱。
 */
export class BrowserLocalAudioProvider implements AudioSourceProvider {
  readonly id = 'browser-local-audio';
  readonly kind: AudioSourceKind = 'local';
  readonly displayName = 'LOCAL AUDIO';

  private readonly audio: HTMLAudioElement;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;

  private readonly playlist: TrackMetadata[] = [];
  private readonly objectUrls: string[] = [];
  private readonly trackFiles = new Map<string, File>();
  private readonly waveformCache = new Map<string, Float32Array>();
  private waveformAbort: AbortController | null = null;
  private trackIndex = 0;
  private volume = 0.8;
  private playMode: PlayMode = 'sequence';
  private loopMode: LoopMode = 'all';
  private shuffle = false;
  private active = false;
  private disposed = false;
  private trackSeq = 0;

  private readonly trackListeners = new Set<TrackListener>();
  private readonly stateListeners = new Set<PlaybackStateListener>();
  private readonly waveformListeners = new Set<WaveformListener>();

  // FFT 分析缓冲（Float32 分贝数组，彻底消除 uint8 255 硬削波死锁）
  private binCount = FFT_SIZE / 2;
  private freqDb = new Float32Array(FFT_SIZE / 2);
  private timeSamples = new Float32Array(FFT_SIZE);

  // 128 段对数频段表（按采样率重建）
  private readonly bandLow = new Float32Array(BAND_COUNT);
  private readonly bandHigh = new Float32Array(BAND_COUNT);
  private bandSampleRate = 0;

  constructor() {
    this.audio = document.createElement('audio');
    this.audio.crossOrigin = 'anonymous';
    this.audio.preload = 'metadata';
    this.audio.volume = this.volume;

    this.audio.addEventListener('play', this.handlePlayPause);
    this.audio.addEventListener('pause', this.handlePlayPause);
    this.audio.addEventListener('ended', this.handleEnded);
    this.audio.addEventListener('timeupdate', this.handlePlayPause);
    this.audio.addEventListener('seeked', this.handlePlayPause);
    this.audio.addEventListener('loadedmetadata', this.handleLoadedMetadata);

    this.rebuildBandTable(DEFAULT_SAMPLE_RATE);
  }

  // ---------------------------------------------------------------------------
  // AudioSourceProvider 生命周期
  // ---------------------------------------------------------------------------

  async activate(): Promise<void> {
    if (this.disposed || this.active) return;
    this.active = true;
    this.emitTrackChange();
    this.emitState();
  }

  async deactivate(): Promise<void> {
    if (!this.active) return;
    this.active = false;
    await this.pause();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;

    this.audio.removeEventListener('play', this.handlePlayPause);
    this.audio.removeEventListener('pause', this.handlePlayPause);
    this.audio.removeEventListener('ended', this.handleEnded);
    this.audio.removeEventListener('timeupdate', this.handlePlayPause);
    this.audio.removeEventListener('seeked', this.handlePlayPause);
    this.audio.removeEventListener('loadedmetadata', this.handleLoadedMetadata);

    try {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    } catch {
      // 忽略卸载阶段的浏览器异常
    }

    for (const url of this.objectUrls) {
      URL.revokeObjectURL(url);
    }
    this.objectUrls.length = 0;

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // 已断开
      }
      this.sourceNode = null;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // 已断开
      }
      this.analyser = null;
    }
    if (this.audioCtx) {
      const ctx = this.audioCtx;
      this.audioCtx = null;
      void ctx.close().catch(() => {
        // 上下文已关闭
      });
    }

    this.playlist.length = 0;
    this.trackFiles.clear();
    this.waveformCache.clear();
    if (this.waveformAbort) {
      this.waveformAbort.abort();
      this.waveformAbort = null;
    }
    this.trackIndex = 0;
    this.trackListeners.clear();
    this.stateListeners.clear();
    this.waveformListeners.clear();
  }

  // ---------------------------------------------------------------------------
  // 本地曲库管理
  // ---------------------------------------------------------------------------

  async addFiles(files: File[], autoPlay = true): Promise<number> {
    if (this.disposed) return 0;

    const wasEmpty = this.playlist.length === 0;
    let added = 0;

    for (const file of files) {
      const dot = file.name.lastIndexOf('.');
      const ext = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : '';
      if (!SUPPORTED_EXTENSIONS.has(ext)) continue;

      const parsed = parseFileName(file.name);
      const url = URL.createObjectURL(file);
      this.objectUrls.push(url);
      this.trackSeq += 1;

      const track: TrackMetadata = {
        id: `${this.id}-${this.trackSeq}`,
        title: parsed.title,
        artist: parsed.artist,
        album: 'Local Library',
        durationSec: 0,
        sourceKind: this.kind,
        uri: url
      };
      this.playlist.push(track);
      this.trackFiles.set(track.id, file);
      added += 1;
    }

    if (added > 0 && wasEmpty) {
      this.trackIndex = 0;
      this.loadCurrentSource();
      if (autoPlay) {
        await this.play();
      } else {
        this.emitTrackChange();
        this.emitState();
      }
    } else if (added > 0) {
      this.emitState();
      this.emitTrackChange();
    }

    return added;
  }

  /**
   * 批量导入 Rust 端扫描并附带真实元数据（lofty）的本地音轨（通过 assetProtocol 流式播放）。
   */
  async addNativeTracks(tracks: ScannedTrack[], autoPlay = true): Promise<number> {
    if (this.disposed || tracks.length === 0) return 0;

    const wasEmpty = this.playlist.length === 0;
    const existingPaths = new Set(
      this.playlist.map((t) => t.filePath?.toLowerCase()).filter((p): p is string => Boolean(p))
    );
    let added = 0;

    for (const item of tracks) {
      const normKey = item.path.toLowerCase();
      if (existingPaths.has(normKey)) continue;
      existingPaths.add(normKey);
      this.trackSeq += 1;

      const track: TrackMetadata = {
        id: `${this.id}-${this.trackSeq}`,
        title: item.title,
        artist: item.artist,
        album: item.album,
        durationSec: Number.isFinite(item.durationSec) && item.durationSec > 0 ? item.durationSec : 0,
        sourceKind: this.kind,
        uri: toStreamableUri(item.path),
        filePath: item.path,
      };
      this.playlist.push(track);
      added += 1;
    }

    if (added > 0 && wasEmpty) {
      this.trackIndex = 0;
      this.loadCurrentSource();
      if (autoPlay) {
        await this.play();
      } else {
        this.emitTrackChange();
        this.emitState();
      }
    } else if (added > 0) {
      this.emitState();
      this.emitTrackChange();
    }

    return added;
  }

  /**
   * 启动时从桌面持久化状态恢复歌单、曲目索引、音量与播放模式（不强制自动开播）。
   */
  restoreLibrary(
    tracks: ScannedTrack[],
    saved: Omit<PersistedLibraryState, 'trackPaths'>
  ): void {
    if (this.disposed) return;
    this.volume = clamp(Number.isFinite(saved.volume) ? saved.volume : 0.8, 0, 1);
    this.audio.volume = this.volume;
    this.loopMode =
      saved.loopMode === 'all' || saved.loopMode === 'one' || saved.loopMode === 'off'
        ? saved.loopMode
        : 'all';
    this.shuffle = Boolean(saved.shuffle);
    this.syncLegacyPlayMode();

    const existingPaths = new Set<string>();
    this.playlist.length = 0;
    for (const item of tracks) {
      const key = item.path.toLowerCase();
      if (existingPaths.has(key)) continue;
      existingPaths.add(key);
      this.trackSeq += 1;
      this.playlist.push({
        id: `${this.id}-${this.trackSeq}`,
        title: item.title,
        artist: item.artist,
        album: item.album,
        durationSec: Number.isFinite(item.durationSec) && item.durationSec > 0 ? item.durationSec : 0,
        sourceKind: this.kind,
        uri: toStreamableUri(item.path),
        filePath: item.path,
      });
    }

    if (this.playlist.length > 0) {
      this.trackIndex = clamp(Math.floor(saved.trackIndex || 0), 0, this.playlist.length - 1);
      this.loadCurrentSource();
    } else {
      this.trackIndex = 0;
      this.emitTrackChange();
      this.emitState();
    }
  }

  getPersistenceSnapshot(): PersistedLibraryState {
    const trackPaths = this.playlist
      .map((t) => t.filePath)
      .filter((p): p is string => typeof p === 'string' && p.length > 0);
    return {
      trackPaths,
      trackIndex: this.playlist.length > 0 ? clamp(this.trackIndex, 0, this.playlist.length - 1) : 0,
      volume: this.volume,
      loopMode: this.loopMode,
      shuffle: this.shuffle,
    };
  }

  getPlaylist(): TrackMetadata[] {
    return this.playlist.map((track) => ({ ...track }));
  }

  async selectTrack(index: number): Promise<void> {
    if (index < 0 || index >= this.playlist.length) return;
    const resume = this.isPlaying();
    this.trackIndex = index;
    this.loadCurrentSource();
    if (resume) {
      await this.play();
    } else {
      this.emitTrackChange();
      this.emitState();
    }
  }

  // ---------------------------------------------------------------------------
  // 播放控制
  // ---------------------------------------------------------------------------

  async play(): Promise<void> {
    if (this.disposed || this.playlist.length === 0) return;
    this.ensureAudioGraph();
    const ctx = this.audioCtx;
    if (ctx && ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // 等待用户手势解锁
      }
    }
    try {
      await this.audio.play();
    } catch {
      // 浏览器自动播放策略拒绝时保持暂停态
    }
    this.emitState();
  }

  async pause(): Promise<void> {
    this.audio.pause();
    this.emitState();
  }

  async togglePlay(): Promise<void> {
    if (this.disposed) return;
    if (this.isPlaying()) {
      await this.pause();
    } else {
      await this.play();
    }
  }

  async next(): Promise<void> {
    if (this.playlist.length === 0) return;
    const nextIndex = this.pickNextIndex(1);
    await this.selectTrack(nextIndex);
  }

  async prev(): Promise<void> {
    if (this.playlist.length === 0) return;
    const prevIndex = this.shuffle ? this.pickNextIndex(1) : this.pickNextIndex(-1);
    await this.selectTrack(prevIndex);
  }

  async seek(timeSec: number): Promise<void> {
    if (this.playlist.length === 0) return;
    const duration = this.audio.duration;
    const maxTime = Number.isFinite(duration) && duration > 0 ? duration : Number.POSITIVE_INFINITY;
    this.audio.currentTime = clamp(timeSec, 0, maxTime);
    this.emitState();
  }

  async setVolume(volume: number): Promise<void> {
    this.volume = clamp(volume, 0, 1);
    this.audio.volume = this.volume;
    this.emitState();
  }

  setPlayMode(mode: PlayMode): void {
    this.playMode = mode;
    if (mode === 'loop-one') {
      this.loopMode = 'one';
      this.shuffle = false;
    } else if (mode === 'shuffle') {
      this.loopMode = 'all';
      this.shuffle = true;
    } else {
      this.loopMode = 'all';
      this.shuffle = false;
    }
    this.emitState();
  }

  setLoopMode(mode: LoopMode): void {
    this.loopMode = mode;
    this.syncLegacyPlayMode();
    this.emitState();
  }

  cycleLoopMode(): LoopMode {
    const order: readonly LoopMode[] = ['all', 'one', 'off'];
    const idx = order.indexOf(this.loopMode);
    this.loopMode = order[(idx + 1) % order.length];
    this.syncLegacyPlayMode();
    this.emitState();
    return this.loopMode;
  }

  setShuffle(enabled: boolean): void {
    this.shuffle = enabled;
    this.syncLegacyPlayMode();
    this.emitState();
  }

  toggleShuffle(): boolean {
    this.shuffle = !this.shuffle;
    this.syncLegacyPlayMode();
    this.emitState();
    return this.shuffle;
  }

  getWaveformPeaks(trackId: string): Float32Array | null {
    return this.waveformCache.get(trackId) ?? null;
  }

  // ---------------------------------------------------------------------------
  // 事件订阅
  // ---------------------------------------------------------------------------

  onTrackChange(cb: TrackListener): () => void {
    this.trackListeners.add(cb);
    return () => {
      this.trackListeners.delete(cb);
    };
  }

  onPlaybackStateChange(cb: PlaybackStateListener): () => void {
    this.stateListeners.add(cb);
    return () => {
      this.stateListeners.delete(cb);
    };
  }

  onWaveformReady(cb: WaveformListener): () => void {
    this.waveformListeners.add(cb);
    return () => {
      this.waveformListeners.delete(cb);
    };
  }

  // ---------------------------------------------------------------------------
  // 逐帧频谱采样
  // ---------------------------------------------------------------------------

  getLatestFrame(out: AudioFrame): boolean {
    const analyser = this.analyser;
    const ctx = this.audioCtx;
    if (!analyser || !ctx || this.disposed) return false;
    if (this.playlist.length === 0) return false;

    if (ctx.sampleRate !== this.bandSampleRate) {
      this.rebuildBandTable(ctx.sampleRate);
    }

    analyser.getFloatFrequencyData(this.freqDb);
    analyser.getFloatTimeDomainData(this.timeSamples);

    const dbs = this.freqDb;
    const maxBin = this.binCount - 1;
    const bins = out.bins;

    const dbToNorm = (db: number): number => {
      if (!Number.isFinite(db)) return 0;
      return clamp((db - MIN_DECIBELS) / DB_RANGE, 0, 1.35);
    };

    for (let i = 0; i < BAND_COUNT; i += 1) {
      const binLow = this.bandLow[i];
      const binHigh = this.bandHigh[i];
      const span = binHigh - binLow;
      let value: number;

      if (span < 1.0) {
        // 低频段（bass / cello）FFT 分辨率不足：在相邻 bin 间线性插值
        const center = 0.5 * (binLow + binHigh);
        const idx0 = clamp(Math.floor(center), 0, maxBin);
        const idx1 = Math.min(idx0 + 1, maxBin);
        const frac = center - idx0;
        value = dbToNorm(dbs[idx0]) * (1 - frac) + dbToNorm(dbs[idx1]) * frac;
      } else {
        // 覆盖多个 bin：取 RMS
        const start = clamp(Math.floor(binLow), 0, maxBin);
        const end = clamp(Math.ceil(binHigh), 0, maxBin);
        let acc = 0;
        let count = 0;
        for (let b = start; b <= end; b += 1) {
          const v = dbToNorm(dbs[b]);
          acc += v * v;
          count += 1;
        }
        value = count > 0 ? Math.sqrt(acc / count) : 0;
      }

      // 柔和感知高频抬升，保留充足动态余量交由慢速 AGC 调度
      const trebleLift = 1.0 + 0.55 * (i / (BAND_COUNT - 1));
      value = value * trebleLift;
      if (!Number.isFinite(value)) value = 0;
      bins[i] = clamp(value, 0, 1.8);
    }

    // 中低频 RMS（约 45 Hz ~ 650 Hz）
    let lowMidAcc = 0;
    for (let i = LOW_MID_START; i <= LOW_MID_END; i += 1) {
      const v = bins[i];
      lowMidAcc += v * v;
    }
    out.lowMidRms = Math.sqrt(lowMidAcc / (LOW_MID_END - LOW_MID_START + 1));

    // 真实采样率与 binCount 计算的 30Hz ~ 105Hz 超低频 RMS（跳过 bin 0 直流分量）
    const binHz = ctx.sampleRate / (this.binCount * 2);
    const subStart = clamp(Math.floor(30 / binHz), 1, maxBin);
    const subEnd = clamp(Math.ceil(105 / binHz), subStart, maxBin);
    let subSq = 0;
    let subCount = 0;
    for (let b = subStart; b <= subEnd; b += 1) {
      const v = dbToNorm(dbs[b]);
      subSq += v * v;
      subCount += 1;
    }
    out.subBassLevel = subCount > 0 ? Math.sqrt(subSq / subCount) : 0;

    // 全频段能量与峰值
    let energyAcc = 0;
    let peak = 0;
    for (let i = 0; i < BAND_COUNT; i += 1) {
      const v = bins[i];
      energyAcc += v * v;
      if (v > peak) peak = v;
    }
    out.energy = Math.sqrt(energyAcc / BAND_COUNT);
    out.peak = peak;

    // 时域波形下采样 2048 -> 128
    const hop = FFT_SIZE / BAND_COUNT;
    const samples = this.timeSamples;
    for (let i = 0; i < BAND_COUNT; i += 1) {
      let sum = 0;
      const base = i * hop;
      for (let j = 0; j < hop; j += 1) {
        sum += samples[base + j];
      }
      out.waveform[i] = clamp(sum / hop, -1, 1);
    }

    out.isPlaying = !this.audio.paused && !this.audio.ended && this.playlist.length > 0;
    out.timestamp = performance.now();
    return true;
  }

  // ---------------------------------------------------------------------------
  // 内部实现
  // ---------------------------------------------------------------------------

  private rebuildBandTable(sampleRate: number): void {
    const ratio = F_MAX / F_MIN;
    const binHz = sampleRate / FFT_SIZE;
    const maxBin = this.binCount - 1;

    for (let i = 0; i < BAND_COUNT; i += 1) {
      const fLow = F_MIN * Math.pow(ratio, i / BAND_COUNT);
      const fHigh = F_MIN * Math.pow(ratio, (i + 1) / BAND_COUNT);
      const binLow = clamp(fLow / binHz, 0, maxBin);
      const binHigh = clamp(fHigh / binHz, 0, maxBin);
      this.bandLow[i] = binLow;
      this.bandHigh[i] = binHigh;
    }
    this.bandSampleRate = sampleRate;
  }

  private ensureAudioGraph(): void {
    if (this.audioCtx) return;
    const Ctor = getAudioContextConstructor();
    if (!Ctor) return;

    const ctx = new Ctor();
    const source = ctx.createMediaElementSource(this.audio);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = FFT_SIZE;
    analyser.minDecibels = MIN_DECIBELS;
    analyser.maxDecibels = MAX_DECIBELS;
    analyser.smoothingTimeConstant = 0.48;

    source.connect(analyser);
    analyser.connect(ctx.destination);

    this.audioCtx = ctx;
    this.sourceNode = source;
    this.analyser = analyser;
    this.binCount = analyser.frequencyBinCount;
    this.freqDb = new Float32Array(this.binCount);
    this.timeSamples = new Float32Array(analyser.fftSize);
    this.rebuildBandTable(ctx.sampleRate);
  }

  private syncLegacyPlayMode(): void {
    if (this.loopMode === 'one') {
      this.playMode = 'loop-one';
    } else if (this.shuffle) {
      this.playMode = 'shuffle';
    } else {
      this.playMode = 'sequence';
    }
  }

  private loadCurrentSource(): void {
    const track = this.playlist[this.trackIndex];
    if (!track) return;
    this.audio.src = track.uri;
    this.audio.load();
    this.emitTrackChange();
    this.emitState();

    // 异步解码整曲静态柱状波形（命中缓存立即回调）
    const cached = this.waveformCache.get(track.id);
    if (cached) {
      this.emitWaveform(track.id, cached);
      return;
    }

    const file = this.trackFiles.get(track.id);
    if (this.waveformAbort) {
      this.waveformAbort.abort();
    }
    const controller = new AbortController();
    this.waveformAbort = controller;
    const trackId = track.id;

    const decodePromise = file
      ? decodeTrackWaveform(file, DEFAULT_WAVEFORM_BARS, controller.signal)
      : decodeTrackWaveformFromUri(track.uri, DEFAULT_WAVEFORM_BARS, controller.signal);

    void decodePromise.then((peaks) => {
      if (this.disposed || controller.signal.aborted) return;
      this.waveformCache.set(trackId, peaks);
      const activeTrack = this.playlist[this.trackIndex];
      if (activeTrack && activeTrack.id === trackId) {
        this.emitWaveform(trackId, peaks);
      }
    });
  }

  private emitWaveform(trackId: string, peaks: Float32Array): void {
    for (const listener of this.waveformListeners) {
      listener(trackId, peaks);
    }
  }

  private pickNextIndex(direction: 1 | -1): number {
    const count = this.playlist.length;
    if (count <= 1) return 0;
    if (this.shuffle) {
      if (count === 2) return (this.trackIndex + 1) % count;
      let candidate = this.trackIndex;
      while (candidate === this.trackIndex) {
        candidate = Math.floor(Math.random() * count);
      }
      return candidate;
    }
    return (this.trackIndex + direction + count) % count;
  }

  private isPlaying(): boolean {
    return !this.audio.paused && !this.audio.ended;
  }

  private emitTrackChange(): void {
    const track = this.playlist[this.trackIndex] ?? null;
    const snapshot: TrackMetadata | null = track ? { ...track } : null;
    for (const listener of this.trackListeners) {
      listener(snapshot);
    }
  }

  private emitState(): void {
    const track = this.playlist[this.trackIndex] ?? null;
    const duration = this.audio.duration;
    const state: PlaybackState = {
      isPlaying: this.isPlaying(),
      currentTimeSec: Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0,
      durationSec: Number.isFinite(duration) && duration > 0 ? duration : (track?.durationSec ?? 0),
      volume: this.volume,
      playMode: this.playMode,
      loopMode: this.loopMode,
      shuffle: this.shuffle,
      canSeek: this.playlist.length > 0,
      canSwitchTrack: this.playlist.length > 1,
      trackIndex: this.trackIndex,
      trackCount: this.playlist.length
    };
    for (const listener of this.stateListeners) {
      listener(state);
    }
  }

  private readonly handlePlayPause = (): void => {
    this.emitState();
  };

  private readonly handleLoadedMetadata = (): void => {
    const track = this.playlist[this.trackIndex];
    const duration = this.audio.duration;
    if (track && Number.isFinite(duration)) {
      track.durationSec = duration;
    }
    this.emitTrackChange();
    this.emitState();
  };

  private readonly handleEnded = (): void => {
    if (this.playlist.length === 0) {
      this.emitState();
      return;
    }
    if (this.loopMode === 'one') {
      this.audio.currentTime = 0;
      void this.audio.play().catch(() => {
        // 自动播放被拦截时保持暂停态
      });
      this.emitState();
      return;
    }
    if (this.loopMode === 'off' && !this.shuffle && this.trackIndex >= this.playlist.length - 1) {
      this.emitState();
      return;
    }
    if (this.loopMode === 'off' && this.playlist.length <= 1) {
      this.emitState();
      return;
    }
    const nextIndex = this.pickNextIndex(1);
    this.trackIndex = nextIndex;
    this.loadCurrentSource();
    void this.play();
  };
}
