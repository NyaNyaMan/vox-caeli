export type AudioSourceKind = 'local' | 'system-sync' | string;

export type PlayMode = 'sequence' | 'loop-one' | 'shuffle';

export type LoopMode = 'all' | 'one' | 'off';

export interface TrackMetadata {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  sourceKind: AudioSourceKind;
  uri: string;
  filePath?: string;
  coverDataUrl?: string;
}

export interface PlaybackState {
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  volume: number;
  playMode: PlayMode;
  loopMode: LoopMode;
  shuffle: boolean;
  canSeek: boolean;
  canSwitchTrack: boolean;
  trackIndex: number;
  trackCount: number;
}

/**
 * 每帧音频分析结果。所有 Float32Array 长度固定为 128。
 */
export interface AudioFrame {
  bins: Float32Array;
  smoothEnvelope: Float32Array;
  transients: Float32Array;
  waveform: Float32Array;
  lowMidRms: number;
  energy: number;
  peak: number;
  /** 根据真实采样率与 binCount 计算的 30Hz ~ 105Hz 线性超低频 RMS (0.0 ~ 1.0+) */
  subBassLevel: number;
  /** 超低频底鼓/定音鼓单发重击瞬态脉冲 (0.0 ~ 1.0，带双门限与冷却门限) */
  kickImpulse: number;
  /** 中高频人声/合唱/弦乐高音非对称平滑包络 (0.0 ~ 1.0) */
  choirSwell: number;
  isPlaying: boolean;
  timestamp: number;
}

export interface AudioSourceProvider {
  readonly id: string;
  readonly kind: AudioSourceKind;
  readonly displayName: string;

  activate(): Promise<void>;
  deactivate(): Promise<void>;
  dispose(): void;

  getLatestFrame(out: AudioFrame): boolean;

  play(): Promise<void>;
  pause(): Promise<void>;
  togglePlay(): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  seek?(timeSec: number): Promise<void>;
  setVolume?(volume: number): Promise<void>;
  setPlayMode?(mode: PlayMode): void;
  setLoopMode?(mode: LoopMode): void;
  setShuffle?(enabled: boolean): void;

  onTrackChange(cb: (track: TrackMetadata | null) => void): () => void;
  onPlaybackStateChange(cb: (state: PlaybackState) => void): () => void;
  onWaveformReady?(cb: (trackId: string, peaks: Float32Array) => void): () => void;
}
