import * as THREE from 'three';
import type { LyricLine, LyricsPayload, SmtcState } from '../desktop/tauriBridge';
import type { CameraModeOverride, ExternalLyricStyle } from '../types/tuning';

const CAMERA_MODE_BADGES: Record<CameraModeOverride, string> = {
  auto: 'CAM: AUTO CRUISE',
  'hero-diagonal': 'CAM: HERO DIAGONAL [LOCK]',
  'bar-low-rake': 'CAM: LOW RAKE [LOCK]',
  'crest-side-track': 'CAM: SIDE TRACK [LOCK]',
  'banked-orbit': 'CAM: BANKED ORBIT [LOCK]',
  'high-horizon': 'CAM: HIGH HORIZON [LOCK]',
};

const LYRIC_SWITCH_MS = 140;
const OPTIMISTIC_SEEK_HOLD_MS = 1400;
const READONLY_SEEK_TOOLTIP = '当前后台播放器未开放外部进度拖动';
const STEP_SEEK_DEBOUNCE_MS = 140;
const CINEMA_GHOST_MS = 2280;
const CINEMA_FAST_GHOST_MS = 960;
const CINEMA_RAPID_SWITCH_MS = 1600;
const CINEMA_SWELL_TAU_SEC = 0.42;
const CINEMA_ENERGY_TAU_SEC = 0.48;
const CINEMA_BASELINE_TAU_SEC = 4.5;

// 3D pure-translation perspective kinematics constants for rear giant ghost lyric (0° locked)
const TWO_PI = Math.PI * 2;
const GHOST_MAX_TX_VW = 10.0;
const GHOST_MAX_TY_VH = 3.2;
const GHOST_MAX_TZ_PX = 75.0;
const GHOST_YAW_GAIN = 22.0;
const GHOST_YAW_DECAY_TAU = 2.4;
const GHOST_PITCH_GAIN = 12.0;
const GHOST_PITCH_DECAY_TAU = 2.2;
const GHOST_CUT_YAW_GUARD = 0.35;
const GHOST_CUT_PITCH_GUARD = 0.25;
const GHOST_CUT_POS_GUARD = 12.0;
const GHOST_NEUTRAL_PITCH = -0.14;

function shortestAngleDelta(target: number, current: number): number {
  let d = (target - current) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  if (d < -Math.PI) d += TWO_PI;
  return d;
}

const VERSE_OFFSETS: readonly string[] = ['0vw', '-4.2vw', '4.2vw'];
const VERSE_SWEEPS: readonly ('sweep-ltr' | 'sweep-rtl' | 'sweep-center')[] = [
  'sweep-ltr',
  'sweep-rtl',
  'sweep-center',
];
const CHORUS_SWEEPS: readonly ('sweep-ltr' | 'sweep-rtl' | 'sweep-center')[] = [
  'sweep-center',
  'sweep-center',
  'sweep-ltr',
  'sweep-center',
  'sweep-rtl',
];

const CINEMA_SERIF_FONT =
  "'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'STSong', 'Yu Mincho', 'Cormorant Garamond', Georgia, serif";
const HUD_SANS_FONT =
  "'Rajdhani', 'Bahnschrift', 'Noto Sans SC', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";
const CINEMA_MIN_FONT_SCALE = 0.72;
const HUD_MIN_FONT_SCALE = 0.76;

let sharedMeasureCtx: CanvasRenderingContext2D | null | undefined;

function getSharedMeasureCtx(): CanvasRenderingContext2D | null {
  if (sharedMeasureCtx !== undefined) {
    return sharedMeasureCtx;
  }
  if (typeof document === 'undefined') {
    sharedMeasureCtx = null;
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    sharedMeasureCtx = canvas.getContext('2d');
  } catch {
    sharedMeasureCtx = null;
  }
  return sharedMeasureCtx;
}

function measureLyricWidthPx(
  text: string,
  fontFamily: string,
  fontSizePx: number,
  letterSpacingEm: number
): number {
  const ctx = getSharedMeasureCtx();
  const charCount = Array.from(text).length;
  const trackingPx = Math.max(0, charCount - 1) * fontSizePx * letterSpacingEm;
  if (ctx) {
    ctx.font = `400 ${fontSizePx}px ${fontFamily}`;
    return ctx.measureText(text).width * 1.03 + trackingPx;
  }
  let weighted = 0;
  for (let i = 0; i < text.length; i += 1) {
    weighted += text.charCodeAt(i) > 0x2e80 ? 1.0 : 0.56;
  }
  return weighted * fontSizePx * 1.03 + trackingPx;
}

interface LyricLayoutFit {
  fontScale: number;
  letterSpacingEm: number;
  wrapped: boolean;
  isWide: boolean;
}

function solveLyricLineLayout(
  text: string,
  opts: {
    fontFamily: string;
    baseFontPx: number;
    defaultLetterSpacingEm: number;
    minLetterSpacingEm: number;
    minFontScale: number;
    safeSingleLinePx: number;
  }
): LyricLayoutFit {
  const {
    fontFamily,
    baseFontPx,
    defaultLetterSpacingEm,
    minLetterSpacingEm,
    minFontScale,
    safeSingleLinePx,
  } = opts;

  const wDefault = measureLyricWidthPx(text, fontFamily, baseFontPx, defaultLetterSpacingEm);
  if (wDefault <= safeSingleLinePx) {
    return {
      fontScale: 1,
      letterSpacingEm: defaultLetterSpacingEm,
      wrapped: false,
      isWide: wDefault > safeSingleLinePx * 0.82,
    };
  }

  const wTight = measureLyricWidthPx(text, fontFamily, baseFontPx, minLetterSpacingEm);
  if (wTight <= safeSingleLinePx) {
    const denom = Math.max(1, wDefault - wTight);
    const t = clamp((wDefault - safeSingleLinePx) / denom, 0, 1);
    return {
      fontScale: 1,
      letterSpacingEm: defaultLetterSpacingEm + (minLetterSpacingEm - defaultLetterSpacingEm) * t,
      wrapped: false,
      isWide: true,
    };
  }

  const neededScale = safeSingleLinePx / Math.max(wTight, 1);
  if (neededScale >= minFontScale) {
    return {
      fontScale: clamp(neededScale, minFontScale, 1),
      letterSpacingEm: minLetterSpacingEm,
      wrapped: false,
      isWide: true,
    };
  }

  return {
    fontScale: Math.max(minFontScale, 0.76),
    letterSpacingEm: Math.min(defaultLetterSpacingEm, 0.06),
    wrapped: true,
    isWide: true,
  };
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  return `${pad2(Math.floor(totalSec / 60))}:${pad2(totalSec % 60)}`;
}

function formatDisplayArtist(smtcArtist: string, matchedArtists: string[]): string {
  const cleanSmtc = smtcArtist.trim();
  if (!cleanSmtc) return '';
  // Check if SMTC only reported a single artist (no multi-artist separators)
  const isSingle = !/[\/、,，&;；]/.test(cleanSmtc);
  if (isSingle && matchedArtists.length > 1) {
    const needle = cleanSmtc.toLowerCase();
    const matched = matchedArtists.some((a) => {
      const al = a.trim().toLowerCase();
      return al.length > 0 && (al === needle || al.includes(needle) || needle.includes(al));
    });
    if (matched) {
      return matchedArtists.length > 4
        ? `${matchedArtists.slice(0, 3).join(' / ')} 等`
        : matchedArtists.join(' / ');
    }
  }
  return cleanSmtc;
}

interface CinemaQueueItem {
  uid: number;
  status: 'active' | 'exiting';
  outerEl: HTMLDivElement;
  transEl: HTMLDivElement;
  exitTimer: number | null;
}

export interface ExternalHudCallbacks {
  onCycleCameraMode: (dir: 1 | -1) => void;
  onSeek: (targetMs: number) => Promise<boolean>;
  playTabSound: () => void;
  playAdjustSound: () => void;
}

/**
 * Plan A External Audio HUD:
 * - Minimal top-left source label & top-right frameless CAM switcher
 * - Tactical bottom-left media pod (sharp 60px cover with fallback + error guard,
 *   razor-thin white progress line, 60fps smart fallback clock for NetEase zero-Timeline SMTC)
 * - Synced lyrics: cinema-focus (pure screen-space optical rack-focus & dual-layer ghost)
 *   and hud-horizon (static horizontal Ace Combat radio subtitle)
 */
export class ExternalHudController {
  private readonly hudRoot: HTMLDivElement;
  private readonly sourceEl: HTMLDivElement;
  private readonly camBtn: HTMLButtonElement;
  private readonly coverWrap: HTMLDivElement;
  private readonly coverImg: HTMLImageElement;
  private readonly titleEl: HTMLHeadingElement;
  private readonly artistEl: HTMLDivElement;
  private readonly progressHit: HTMLDivElement;
  private readonly progressFill: HTMLDivElement;
  private readonly progressPreview: HTMLDivElement;
  private readonly timeEl: HTMLDivElement;

  private readonly lyricsLayer: HTMLDivElement;
  private readonly cinemaContainer: HTMLDivElement;
  private readonly cinemaStage: HTMLDivElement;
  private readonly hudContainer: HTMLDivElement;
  private readonly hudGroup: HTMLDivElement;
  private readonly hudPrimary: HTMLSpanElement;
  private readonly hudTrans: HTMLDivElement;

  private readonly callbacks: ExternalHudCallbacks;

  private active = false;
  private hudVisible = true;
  private optionsOpen = false;
  private sourceFallbackLabel = 'EXTERNAL AUDIO';
  private smtc: SmtcState | null = null;
  private lyrics: LyricLine[] = [];
  private matchedArtists: string[] = [];
  private fallbackCoverUrl: string | null = null;
  private fallbackDurationMs = 0;
  private trackGen = 0;
  private lyricStyle: ExternalLyricStyle = 'cinema-focus';
  private showTranslation = true;
  private lyricOffsetMs = 0;

  // Same-node dual-shell queue (max 2 items: 1 active + 1 exiting) & mood choreography for cinema-focus
  private cinemaQueue: CinemaQueueItem[] = [];
  private nextCinemaUid = 1;
  private smoothLyricSwell = 0;
  private smoothLyricEnergy = 0;
  private cinemaEnergyBaseline = 0.28;
  private lastAppliedSwellStr = '';
  private lastAppliedEnergyStr = '';
  private cinemaSequence = 0;
  private verseOffsetIdx = 0;
  private chorusSweepIdx = 0;
  private lastCinemaSwitchPerfMs = 0;

  // Zero-GC scratch vectors & pure 3-axis camera perspective translation for rear giant ghost lyric
  private readonly camFwd = new THREE.Vector3();
  private readonly prevCamPos = new THREE.Vector3();
  private readonly camPosDelta = new THREE.Vector3();
  private hasPrevCamAngles = false;
  private prevCamYaw = 0;
  private prevCamPitch = 0;
  private ghostAccX = 0;
  private ghostAccY = 0;
  private smoothAccX = 0;
  private smoothAccY = 0;
  private smoothTzPx = 0;
  private lastGhostTx = '';
  private lastGhostTy = '';
  private lastGhostTz = '';

  // Smart fallback clock state (for NetEase PC native SMTC reporting EndTime=0 & Position=0)
  private lastTrackKey = '';
  private fallbackClockMs = 0;
  private fallbackLastPerfMs = 0;
  private fallbackTrackStartPerfMs = 0;
  private fallbackAwaitingAudioStart = false;
  private hasRealSmtcTimeline = false;
  private scrubbing = false;
  private scrubPreviewMs: number | null = null;
  private seekRequestSeq = 0;
  private sessionSeekRejected = false;
  private optimisticSeekPosMs: number | null = null;
  private optimisticSeekSetAtMs = 0;
  private optimisticSeekPlaying = false;
  private stepSeekPendingMs: number | null = null;
  private stepSeekTimer: number | null = null;

  private currentLineIdx = -2;
  private switchTimer: number | null = null;
  private camFlashTimer: number | null = null;
  private readonly failedCoverUrls = new Set<string>();
  private disposed = false;

  constructor(
    parent: HTMLElement,
    initialCameraMode: CameraModeOverride,
    callbacks: ExternalHudCallbacks
  ) {
    this.callbacks = callbacks;

    this.hudRoot = document.createElement('div');
    this.hudRoot.className = 'sw-ext-hud';

    this.sourceEl = document.createElement('div');
    this.sourceEl.className = 'sw-ext-source';
    this.sourceEl.textContent = 'EXTERNAL';

    this.camBtn = document.createElement('button');
    this.camBtn.type = 'button';
    this.camBtn.className = 'sw-ext-cam';
    this.camBtn.textContent = CAMERA_MODE_BADGES[initialCameraMode] ?? 'CAM: AUTO CRUISE';
    this.camBtn.classList.toggle('is-locked', initialCameraMode !== 'auto');
    this.camBtn.addEventListener('click', this.handleCamClick);
    this.camBtn.addEventListener('contextmenu', this.handleCamContextMenu);

    // Tactical bottom-left media pod
    const pod = document.createElement('div');
    pod.className = 'sw-ext-pod';

    this.coverWrap = document.createElement('div');
    this.coverWrap.className = 'sw-ext-cover-wrap is-empty';
    this.coverImg = document.createElement('img');
    this.coverImg.className = 'sw-ext-cover';
    this.coverImg.alt = '';
    this.coverImg.addEventListener('error', this.handleCoverError);
    this.coverWrap.appendChild(this.coverImg);

    const meta = document.createElement('div');
    meta.className = 'sw-ext-meta';

    this.titleEl = document.createElement('h2');
    this.titleEl.className = 'sw-ext-title';
    this.titleEl.textContent = 'EXTERNAL AUDIO';

    this.artistEl = document.createElement('div');
    this.artistEl.className = 'sw-ext-artist';
    this.artistEl.textContent = '';

    this.progressHit = document.createElement('div');
    this.progressHit.className = 'sw-ext-progress-hit';
    const progTrack = document.createElement('div');
    progTrack.className = 'sw-ext-progress-track';
    this.progressFill = document.createElement('div');
    this.progressFill.className = 'sw-ext-progress-fill';
    progTrack.appendChild(this.progressFill);
    this.progressPreview = document.createElement('div');
    this.progressPreview.className = 'sw-ext-progress-preview';
    this.progressPreview.textContent = '00:00';
    this.progressHit.append(progTrack, this.progressPreview);

    this.progressHit.addEventListener('pointerdown', this.handleProgressPointerDown);
    this.progressHit.addEventListener('pointermove', this.handleProgressPointerMove);
    this.progressHit.addEventListener('pointerleave', this.handleProgressPointerLeave);
    window.addEventListener('pointermove', this.handleWindowPointerMove);
    window.addEventListener('pointerup', this.handleWindowPointerUp);
    window.addEventListener('pointercancel', this.handleWindowPointerCancel);

    this.timeEl = document.createElement('div');
    this.timeEl.className = 'sw-ext-time';
    this.timeEl.textContent = '00:00 / 00:00';

    meta.append(this.titleEl, this.artistEl, this.progressHit, this.timeEl);
    pod.append(this.coverWrap, meta);
    this.hudRoot.append(this.sourceEl, this.camBtn, pod);

    // Foreground GPU-accelerated DOM subtitle layer (cinema-focus + hud-horizon)
    this.lyricsLayer = document.createElement('div');
    this.lyricsLayer.className = 'sw-lyrics-layer';

    this.cinemaContainer = document.createElement('div');
    this.cinemaContainer.className = 'sw-lyrics-cinema';
    const cinemaMist = document.createElement('div');
    cinemaMist.className = 'sw-cinema-mist';
    cinemaMist.setAttribute('aria-hidden', 'true');
    const cinemaWarmAura = document.createElement('div');
    cinemaWarmAura.className = 'sw-cinema-warm-aura';
    cinemaWarmAura.setAttribute('aria-hidden', 'true');
    const cinemaFlare = document.createElement('div');
    cinemaFlare.className = 'sw-cinema-flare';
    cinemaFlare.setAttribute('aria-hidden', 'true');
    this.cinemaStage = document.createElement('div');
    this.cinemaStage.className = 'sw-cinema-stage';
    this.cinemaContainer.append(cinemaMist, cinemaWarmAura, cinemaFlare, this.cinemaStage);

    this.hudContainer = document.createElement('div');
    this.hudContainer.className = 'sw-lyrics-hud-horizon';
    this.hudGroup = document.createElement('div');
    this.hudGroup.className = 'sw-lyric-line-group';
    const hudPrimaryRow = document.createElement('div');
    hudPrimaryRow.className = 'sw-hud-primary-row';
    const leftTick = document.createElement('span');
    leftTick.className = 'sw-hud-tick';
    const rightTick = document.createElement('span');
    rightTick.className = 'sw-hud-tick';
    this.hudPrimary = document.createElement('span');
    this.hudPrimary.className = 'sw-lyric-primary';
    hudPrimaryRow.append(leftTick, this.hudPrimary, rightTick);
    this.hudTrans = document.createElement('div');
    this.hudTrans.className = 'sw-lyric-trans';
    this.hudGroup.append(hudPrimaryRow, this.hudTrans);
    this.hudContainer.appendChild(this.hudGroup);

    this.lyricsLayer.append(this.cinemaContainer, this.hudContainer);
    parent.append(this.lyricsLayer, this.hudRoot);
  }

  private isSeekable(): boolean {
    return (
      this.active &&
      Boolean(this.smtc?.hasSession) &&
      Boolean(this.smtc?.canSeek) &&
      this.hasRealSmtcTimeline &&
      this.getEffectiveDurationMs() > 0 &&
      !this.sessionSeekRejected
    );
  }

  private resetSeekState(): void {
    this.seekRequestSeq += 1;
    if (this.stepSeekTimer !== null) {
      window.clearTimeout(this.stepSeekTimer);
      this.stepSeekTimer = null;
    }
    this.stepSeekPendingMs = null;
    this.scrubbing = false;
    this.scrubPreviewMs = null;
    this.optimisticSeekPosMs = null;
    this.optimisticSeekSetAtMs = 0;
    this.optimisticSeekPlaying = false;
    this.sessionSeekRejected = false;
    this.progressHit.classList.remove('is-scrubbing', 'is-hovering');
  }

  private syncSeekableUi(): void {
    const canSeek = this.isSeekable();
    const hasSession = this.active && Boolean(this.smtc?.hasSession);
    this.progressHit.classList.toggle('is-calibratable', canSeek);
    this.progressHit.classList.toggle('is-readonly', hasSession && !canSeek);
    if (hasSession && !canSeek) {
      this.progressHit.title = READONLY_SEEK_TOOLTIP;
    } else {
      this.progressHit.removeAttribute('title');
    }
    if (!canSeek) {
      this.scrubbing = false;
      this.scrubPreviewMs = null;
      this.progressHit.classList.remove('is-scrubbing', 'is-hovering');
    }
  }

  private updatePreviewAtClientX(clientX: number): number | null {
    const durMs = this.getEffectiveDurationMs();
    if (durMs <= 0) return null;
    const rect = this.progressHit.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const frac = clamp((clientX - rect.left) / rect.width, 0, 1);
    const targetMs = frac * durMs;
    this.progressPreview.textContent = formatMs(targetMs);
    this.progressPreview.style.left = `${(frac * 100).toFixed(2)}%`;
    return targetMs;
  }

  private updateScrubPreview(clientX: number): void {
    if (!this.isSeekable()) return;
    const targetMs = this.updatePreviewAtClientX(clientX);
    if (targetMs === null) return;
    const durMs = this.getEffectiveDurationMs();
    const clampedMs = clamp(targetMs, 0, durMs);
    this.scrubPreviewMs = clampedMs;
    this.syncProgressUi(clampedMs, durMs);
  }

  private commitSmtcSeek(targetMs: number, playSound = true): void {
    const durMs = this.getEffectiveDurationMs();
    if (durMs <= 0 || !this.isSeekable()) return;
    if (this.stepSeekTimer !== null) {
      window.clearTimeout(this.stepSeekTimer);
      this.stepSeekTimer = null;
    }
    this.stepSeekPendingMs = null;
    const clampedMs = clamp(targetMs, 0, durMs);
    const reqSeq = ++this.seekRequestSeq;
    const trackGenAtReq = this.trackGen;
    const isPlaying = this.smtc?.playbackStatus === 'Playing';

    this.optimisticSeekPosMs = clampedMs;
    this.optimisticSeekSetAtMs = Date.now();
    this.optimisticSeekPlaying = isPlaying;
    this.syncProgressUi(clampedMs, durMs);
    if (playSound) {
      this.callbacks.playAdjustSound();
    }

    const rollbackToReal = (): void => {
      this.optimisticSeekPosMs = null;
      this.optimisticSeekSetAtMs = 0;
      const realDur = this.getEffectiveDurationMs();
      const realPos = this.getPositionMs(realDur, this.smtc?.playbackStatus === 'Playing', 0);
      this.syncProgressUi(realPos, realDur);
      this.syncLyricAtPosition(realPos, false);
    };

    void this.callbacks.onSeek(clampedMs).then(
      (ok) => {
        if (this.disposed || reqSeq !== this.seekRequestSeq || trackGenAtReq !== this.trackGen) {
          return;
        }
        if (ok) {
          this.optimisticSeekPosMs = clampedMs;
          this.optimisticSeekSetAtMs = Date.now();
          this.optimisticSeekPlaying = this.smtc?.playbackStatus === 'Playing';
          this.syncProgressUi(clampedMs, this.getEffectiveDurationMs());
          this.syncLyricAtPosition(clampedMs, false);
        } else {
          this.sessionSeekRejected = true;
          this.syncSeekableUi();
          rollbackToReal();
        }
      },
      () => {
        if (this.disposed || reqSeq !== this.seekRequestSeq || trackGenAtReq !== this.trackGen) {
          return;
        }
        rollbackToReal();
      }
    );
  }

  private readonly handleProgressPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || !this.isSeekable() || this.optionsOpen || !this.hudVisible) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.scrubbing = true;
    this.progressHit.classList.add('is-scrubbing', 'is-hovering');
    this.updateScrubPreview(event.clientX);
  };

  private readonly handleProgressPointerMove = (event: PointerEvent): void => {
    if (!this.isSeekable() || this.optionsOpen || !this.hudVisible) return;
    this.progressHit.classList.add('is-hovering');
    this.updatePreviewAtClientX(event.clientX);
  };

  private readonly handleProgressPointerLeave = (): void => {
    if (!this.scrubbing) {
      this.progressHit.classList.remove('is-hovering');
    }
  };

  private readonly handleWindowPointerMove = (event: PointerEvent): void => {
    if (!this.scrubbing) return;
    this.updateScrubPreview(event.clientX);
  };

  private readonly handleWindowPointerCancel = (): void => {
    if (!this.scrubbing) return;
    this.scrubbing = false;
    this.scrubPreviewMs = null;
    this.progressHit.classList.remove('is-scrubbing', 'is-hovering');
    const durMs = this.getEffectiveDurationMs();
    const realPos = this.getPositionMs(durMs, this.smtc?.playbackStatus === 'Playing', 0);
    this.syncProgressUi(realPos, durMs);
  };

  private readonly handleWindowPointerUp = (): void => {
    if (!this.scrubbing) return;
    const targetMs = this.scrubPreviewMs;
    this.scrubbing = false;
    this.scrubPreviewMs = null;
    this.progressHit.classList.remove('is-scrubbing');
    if (targetMs !== null && this.isSeekable()) {
      this.commitSmtcSeek(targetMs);
    } else {
      const durMs = this.getEffectiveDurationMs();
      const realPos = this.getPositionMs(durMs, this.smtc?.playbackStatus === 'Playing', 0);
      this.syncProgressUi(realPos, durMs);
    }
  };

  /**
   * Seeks the background SMTC player (debounced for keyboard/gamepad step/analog hold).
   * Returns false when the background player does not expose SMTC seek controls.
   */
  calibrateByMs(deltaMs: number): boolean {
    if (!this.isSeekable()) return false;
    const durMs = this.getEffectiveDurationMs();
    const basePos =
      this.stepSeekPendingMs ??
      this.getPositionMs(durMs, this.smtc?.playbackStatus === 'Playing', 0);
    const nextPos = clamp(basePos + deltaMs, 0, durMs);
    this.stepSeekPendingMs = nextPos;
    this.syncProgressUi(nextPos, durMs);
    if (this.stepSeekTimer !== null) {
      window.clearTimeout(this.stepSeekTimer);
    }
    this.stepSeekTimer = window.setTimeout(() => {
      this.stepSeekTimer = null;
      const target = this.stepSeekPendingMs;
      this.stepSeekPendingMs = null;
      if (target !== null && this.isSeekable()) {
        this.commitSmtcSeek(target, false);
      }
    }, STEP_SEEK_DEBOUNCE_MS);
    return true;
  }

  private readonly handleCoverError = (): void => {
    const src = this.coverImg.getAttribute('src');
    if (src) {
      this.failedCoverUrls.add(src);
    }
    this.coverWrap.classList.add('is-empty');
    this.coverImg.removeAttribute('src');
    // Immediately fall back to NetEase cover if SMTC cover failed to decode
    if (this.fallbackCoverUrl && !this.failedCoverUrls.has(this.fallbackCoverUrl)) {
      this.coverImg.src = this.fallbackCoverUrl;
      this.coverWrap.classList.remove('is-empty');
    }
  };

  private readonly handleCamClick = (event: MouseEvent): void => {
    if (!this.active || this.optionsOpen || !this.hudVisible) return;
    event.stopPropagation();
    this.camBtn.blur();
    this.callbacks.playTabSound();
    this.callbacks.onCycleCameraMode(1);
  };

  private readonly handleCamContextMenu = (event: MouseEvent): void => {
    if (!this.active || this.optionsOpen || !this.hudVisible) return;
    event.preventDefault();
    event.stopPropagation();
    this.camBtn.blur();
    this.callbacks.playTabSound();
    this.callbacks.onCycleCameraMode(-1);
  };

  setActive(active: boolean, sourceFallbackLabel?: string): void {
    this.active = active;
    if (!active) {
      this.hasPrevCamAngles = false;
      this.resetSeekState();
    }
    if (sourceFallbackLabel) {
      this.sourceFallbackLabel = sourceFallbackLabel;
    }
    this.hudRoot.classList.toggle('is-active', active);
    this.lyricsLayer.classList.toggle('is-active', active);
    this.renderMeta();
    this.syncSeekableUi();
    this.syncLyricsVisibility();
  }

  setSourceFallbackLabel(label: string): void {
    this.sourceFallbackLabel = label;
    this.renderMeta();
  }

  setHudVisible(visible: boolean): void {
    this.hudVisible = visible;
    this.hudRoot.classList.toggle('is-hidden', !visible);
    this.lyricsLayer.classList.toggle('is-hidden', !visible);
  }

  setOptionsOpen(open: boolean): void {
    this.optionsOpen = open;
    this.hudRoot.classList.toggle('is-options-open', open);
    this.lyricsLayer.classList.toggle('is-options-open', open);
  }

  setCameraMode(mode: CameraModeOverride): void {
    this.camBtn.textContent = CAMERA_MODE_BADGES[mode] ?? 'CAM: AUTO CRUISE';
    this.camBtn.classList.toggle('is-locked', mode !== 'auto');
    this.camBtn.classList.add('is-flash');
    if (this.camFlashTimer !== null) {
      window.clearTimeout(this.camFlashTimer);
    }
    this.camFlashTimer = window.setTimeout(() => {
      this.camBtn.classList.remove('is-flash');
      this.camFlashTimer = null;
    }, 240);
  }

  setLyricSettings(
    style: ExternalLyricStyle,
    showTranslation: boolean,
    offsetMs: number
  ): void {
    const prevStyle = this.lyricStyle;
    const prevTrans = this.showTranslation;
    this.lyricStyle = style;
    this.showTranslation = showTranslation;
    this.lyricOffsetMs = Number.isFinite(offsetMs) ? offsetMs : 0;

    if (style !== prevStyle) {
      this.hasPrevCamAngles = false;
      this.clearCinemaLayers();
      this.applyLyricContent(this.currentLineIdx, false);
      this.syncLyricsVisibility();
      return;
    }

    if (style === 'cinema-focus' && showTranslation !== prevTrans) {
      const activeItem = this.cinemaQueue.find((item) => item.status === 'active');
      if (activeItem) {
        const idx = this.currentLineIdx;
        const line = idx >= 0 && idx < this.lyrics.length ? this.lyrics[idx] : null;
        const transText =
          showTranslation && line?.translation && line.translation.trim()
            ? line.translation.trim()
            : '';
        activeItem.transEl.textContent = transText;
        activeItem.transEl.style.display = transText ? 'block' : 'none';
      }
      return;
    }

    if (style === 'hud-horizon') {
      this.applyLyricContent(this.currentLineIdx, false);
    }
    this.syncLyricsVisibility();
  }

  getTrackGen(): number {
    return this.trackGen;
  }

  updateSmtc(state: SmtcState): void {
    const trackKey = state.hasSession
      ? `${state.sourceApp}|${state.title.trim()}|${state.artist.trim()}|${state.album.trim()}`
      : '';
    if (trackKey !== this.lastTrackKey) {
      this.lastTrackKey = trackKey;
      this.trackGen += 1;
      this.resetSeekState();
      const nowPerf = performance.now();
      this.fallbackClockMs = 0;
      this.fallbackLastPerfMs = nowPerf;
      this.fallbackTrackStartPerfMs = nowPerf;
      this.fallbackAwaitingAudioStart = true;
      this.hasRealSmtcTimeline = false;
      this.failedCoverUrls.clear();
      // Immediately clear previous track's cover, artists & lyrics so nothing stale leaks
      this.coverWrap.classList.add('is-empty');
      this.coverImg.removeAttribute('src');
      this.matchedArtists = [];
      this.lyrics = [];
      this.fallbackDurationMs = 0;
      this.fallbackCoverUrl = null;
      this.currentLineIdx = -2;
      this.cinemaSequence = 0;
      this.verseOffsetIdx = 0;
      this.chorusSweepIdx = 0;
      this.lastCinemaSwitchPerfMs = 0;
      this.cinemaEnergyBaseline = 0.28;
      this.clearCinemaLayers();
      this.applyLyricContent(-1, false);
      this.syncLyricsVisibility();
    }
    this.hasRealSmtcTimeline =
      Boolean(state.hasTimeline) && (state.durationMs > 0 || state.positionMs > 0);
    this.smtc = state;
    if (this.optimisticSeekPosMs !== null && state.hasTimeline) {
      const nowMs = Date.now();
      const heldMs = nowMs - this.optimisticSeekSetAtMs;
      const expectedOpt =
        this.optimisticSeekPosMs + (this.optimisticSeekPlaying && heldMs > 0 ? heldMs : 0);
      const nearTarget = Math.abs(state.positionMs - expectedOpt) <= 2500;
      const freshTimelineAfterSeek =
        heldMs >= 120 && state.lastUpdatedMs >= this.optimisticSeekSetAtMs - 50;
      if (nearTarget || freshTimelineAfterSeek) {
        this.optimisticSeekPosMs = null;
        this.optimisticSeekSetAtMs = 0;
      }
    }
    this.renderMeta();
    this.syncSeekableUi();
  }

  setLyricsPayload(payload: LyricsPayload, expectedTrackGen?: number): void {
    if (expectedTrackGen !== undefined && expectedTrackGen !== this.trackGen) {
      return;
    }
    this.lyrics = Array.isArray(payload.lines) ? payload.lines : [];
    this.matchedArtists = Array.isArray(payload.matchedArtists) ? payload.matchedArtists : [];
    this.fallbackDurationMs =
      typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs)
        ? Math.max(0, payload.durationMs)
        : 0;
    this.fallbackCoverUrl =
      typeof payload.coverDataUrl === 'string' && payload.coverDataUrl.length > 0
        ? payload.coverDataUrl
        : null;
    this.currentLineIdx = -2;
    this.renderMeta();
    this.syncSeekableUi();
    this.clearCinemaLayers();
    this.applyLyricContent(-1, false);
    this.syncLyricsVisibility();
  }

  private renderMeta(): void {
    const s = this.smtc;
    if (!s || !s.hasSession) {
      this.sourceEl.textContent = `EXTERNAL  ${this.sourceFallbackLabel}`;
      this.titleEl.textContent = this.sourceFallbackLabel;
      this.artistEl.textContent = '';
      this.coverWrap.classList.add('is-empty');
      this.coverImg.removeAttribute('src');
      this.progressFill.style.width = '0%';
      this.timeEl.textContent = '00:00 / 00:00';
      return;
    }

    const srcName = s.sourceApp || this.sourceFallbackLabel;
    this.sourceEl.textContent =
      srcName === 'EXTERNAL AUDIO' ? 'EXTERNAL AUDIO' : `EXTERNAL  ${srcName}`;

    this.titleEl.textContent = s.title.trim() || srcName;
    const displayArtist = formatDisplayArtist(s.artist, this.matchedArtists);
    const subParts: string[] = [];
    if (displayArtist) subParts.push(displayArtist);
    if (s.album.trim() && s.album.trim() !== s.title.trim()) subParts.push(s.album.trim());
    this.artistEl.textContent = subParts.join('  ·  ');

    // Pick SMTC cover first (unless it failed to decode), else NetEase fallback cover
    const smtcCover =
      s.coverDataUrl && !this.failedCoverUrls.has(s.coverDataUrl) ? s.coverDataUrl : null;
    const fallbackCover =
      this.fallbackCoverUrl && !this.failedCoverUrls.has(this.fallbackCoverUrl)
        ? this.fallbackCoverUrl
        : null;
    const coverUrl = smtcCover || fallbackCover;

    if (coverUrl) {
      if (this.coverImg.getAttribute('src') !== coverUrl) {
        this.coverImg.src = coverUrl;
      }
      this.coverWrap.classList.remove('is-empty');
    } else {
      this.coverWrap.classList.add('is-empty');
      this.coverImg.removeAttribute('src');
    }
  }

  private getEffectiveDurationMs(): number {
    const smtcDur = this.smtc?.durationMs ?? 0;
    if (smtcDur > 0) return smtcDur;
    if (this.fallbackDurationMs > 0) return this.fallbackDurationMs;
    if (this.lyrics.length > 0) {
      return this.lyrics[this.lyrics.length - 1].timeMs + 10_000;
    }
    return 0;
  }

  private getPositionMs(
    effectiveDurMs: number,
    audioPlayingHint: boolean,
    audioSignalLevel: number
  ): number {
    const s = this.smtc;
    if (!s || !s.hasSession) return 0;

    if (this.hasRealSmtcTimeline) {
      if (this.optimisticSeekPosMs !== null) {
        const heldMs = Date.now() - this.optimisticSeekSetAtMs;
        if (heldMs <= OPTIMISTIC_SEEK_HOLD_MS) {
          let optPos = this.optimisticSeekPosMs;
          if (this.optimisticSeekPlaying && heldMs > 0) {
            optPos += heldMs;
          }
          if (effectiveDurMs > 0) {
            optPos = Math.min(optPos, effectiveDurMs);
          }
          return Math.max(0, optPos);
        }
        this.optimisticSeekPosMs = null;
        this.optimisticSeekSetAtMs = 0;
      }
      let pos = s.positionMs;
      if (s.playbackStatus === 'Playing' && s.lastUpdatedMs > 0) {
        const rawElapsed = Math.max(0, Date.now() - s.lastUpdatedMs);
        // Reject stale timestamps (> 15s) or unreasonable forward extrapolation
        const withinReason =
          rawElapsed <= 15_000 &&
          (effectiveDurMs <= 0 || pos + rawElapsed <= effectiveDurMs + 5_000);
        if (withinReason) {
          pos += rawElapsed;
        }
      }
      if (effectiveDurMs > 0) {
        pos = Math.min(pos, effectiveDurMs);
      }
      return Math.max(0, pos);
    }

    // Smart local high-precision fallback clock for players without SMTC timeline
    const nowPerf = performance.now();
    const isPlaying =
      s.playbackStatus === 'Playing' ||
      (s.playbackStatus !== 'Paused' && audioPlayingHint);

    // Wait at 0ms during network buffering silence until real audio starts (or 1.5s max guard)
    if (this.fallbackAwaitingAudioStart) {
      const audioStarted = audioSignalLevel > 0.025;
      const waitTimedOut =
        isPlaying && nowPerf - this.fallbackTrackStartPerfMs >= 1500;
      if (!audioStarted && !waitTimedOut) {
        this.fallbackClockMs = 0;
        this.fallbackLastPerfMs = nowPerf;
        return 0;
      }
      this.fallbackAwaitingAudioStart = false;
      this.fallbackLastPerfMs = nowPerf;
    }

    if (isPlaying && this.fallbackLastPerfMs > 0) {
      const elapsed = Math.min(250, Math.max(0, nowPerf - this.fallbackLastPerfMs));
      this.fallbackClockMs += elapsed;
    }
    this.fallbackLastPerfMs = nowPerf;
    if (effectiveDurMs > 0) {
      this.fallbackClockMs = Math.min(this.fallbackClockMs, effectiveDurMs);
    }
    return Math.max(0, this.fallbackClockMs);
  }

  private findActiveLyricIndex(posMs: number): number {
    const lines = this.lyrics;
    if (lines.length === 0) return -1;
    const target = posMs + this.lyricOffsetMs;
    // Strict intro guard: keep lyrics completely blank before the first timestamp
    if (target < lines[0].timeMs) {
      return -1;
    }
    let lo = 0;
    let hi = lines.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].timeMs <= target) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  private clearCinemaLayers(): void {
    for (const item of this.cinemaQueue) {
      if (item.exitTimer !== null) {
        window.clearTimeout(item.exitTimer);
        item.exitTimer = null;
      }
      item.outerEl.remove();
    }
    this.cinemaQueue = [];
  }

  private createCinemaItem(
    primary: string,
    translation: string | null,
    animate: boolean
  ): CinemaQueueItem {
    // Lock dual-mood choreography once at creation (never changes mid-line or on exit)
    const isChorus =
      this.smoothLyricSwell > 0.36 ||
      this.smoothLyricEnergy > Math.max(0.46, this.cinemaEnergyBaseline * 1.18);

    const uid = this.nextCinemaUid++;
    this.cinemaSequence += 1;
    const sweepClass = isChorus
      ? CHORUS_SWEEPS[this.chorusSweepIdx++ % CHORUS_SWEEPS.length]
      : VERSE_SWEEPS[this.cinemaSequence % VERSE_SWEEPS.length];
    const baseScale = isChorus ? 1.07 : 0.95;
    const defaultLetterSpacingEm = isChorus ? 0.19 : 0.15;
    const vw = Math.max(320, window.innerWidth || 1280);
    const stageW = Math.min(vw * 0.86, 1520);
    const baseFontPx = clamp(vw * 0.025, 23, 35);
    const maxMotionScale = baseScale * 1.04;
    const screenBudget = Math.min(vw * 0.80, stageW * 0.96);
    const safeSingleLinePx = Math.max(200, screenBudget / maxMotionScale - baseFontPx * 1.6);
    const layout = solveLyricLineLayout(primary, {
      fontFamily: CINEMA_SERIF_FONT,
      baseFontPx,
      defaultLetterSpacingEm,
      minLetterSpacingEm: 0.05,
      minFontScale: CINEMA_MIN_FONT_SCALE,
      safeSingleLinePx,
    });
    const offsetX =
      isChorus || layout.isWide
        ? '0vw'
        : VERSE_OFFSETS[this.verseOffsetIdx++ % VERSE_OFFSETS.length];
    const enterClass = animate ? 'is-entering' : 'is-steady';

    // Outer shell: identity transform/opacity/filter while active; ONLY triggers exit envelope
    const outerEl = document.createElement('div');
    outerEl.className = `sw-cinema-outer ${isChorus ? 'is-chorus' : 'is-verse'} ${sweepClass}`;
    outerEl.dataset.uid = String(uid);
    outerEl.style.setProperty('--entry-offset-x', offsetX);
    outerEl.style.setProperty('--entry-base-scale', baseScale.toFixed(3));

    // Rear giant double-exposure blurred backdrop with dedicated 3D camera perspective stage
    const backdropOuter = document.createElement('div');
    backdropOuter.className = 'sw-cinema-backdrop-outer';
    backdropOuter.setAttribute('aria-hidden', 'true');
    const backdropFade = document.createElement('div');
    backdropFade.className = 'sw-cinema-backdrop-fade';
    const backdropIn = document.createElement('div');
    backdropIn.className = `sw-cinema-backdrop-in ${enterClass}`;
    const ghostStage = document.createElement('div');
    ghostStage.className = 'cinematic-ghost-stage';
    const backdropEl = document.createElement('div');
    backdropEl.className = 'sw-cinema-backdrop';
    backdropEl.textContent = primary;
    ghostStage.appendChild(backdropEl);
    backdropIn.appendChild(ghostStage);
    backdropFade.appendChild(backdropIn);
    backdropOuter.appendChild(backdropFade);

    // Inner shell: rack-in + mask sweep + 18s continuous dolly (classes NEVER removed on exit!)
    const innerEl = document.createElement('div');
    innerEl.className = `sw-cinema-inner ${enterClass}`;

    const fgOffset = document.createElement('div');
    fgOffset.className = 'sw-cinema-fg-offset';
    const fgDolly = document.createElement('div');
    fgDolly.className = 'sw-cinema-fg-dolly';
    const fgMask = document.createElement('div');
    fgMask.className = 'sw-cinema-fg-mask';

    const primaryEl = document.createElement('div');
    primaryEl.className = layout.wrapped ? 'sw-cinema-primary is-wrapped' : 'sw-cinema-primary';
    primaryEl.style.setProperty('--cinema-font-scale', layout.fontScale.toFixed(3));
    primaryEl.style.setProperty(
      '--cinema-letter-spacing',
      `${layout.letterSpacingEm.toFixed(3)}em`
    );
    primaryEl.textContent = primary;
    primaryEl.dataset.text = primary;

    const transEl = document.createElement('div');
    transEl.className = 'sw-cinema-trans';
    transEl.textContent = translation ?? '';
    transEl.style.display = translation ? 'block' : 'none';

    fgMask.append(primaryEl, transEl);
    fgDolly.appendChild(fgMask);
    fgOffset.appendChild(fgDolly);
    innerEl.appendChild(fgOffset);
    outerEl.append(backdropOuter, innerEl);

    return {
      uid,
      status: 'active',
      outerEl,
      transEl,
      exitTimer: null,
    };
  }

  private transitionActiveToExiting(fastExit = false): void {
    // Enforce max 1 exiting item (max 2 total in queue) by evicting older exiting nodes
    const remaining: CinemaQueueItem[] = [];
    for (const item of this.cinemaQueue) {
      if (item.status === 'exiting') {
        if (item.exitTimer !== null) {
          window.clearTimeout(item.exitTimer);
          item.exitTimer = null;
        }
        item.outerEl.remove();
      } else {
        remaining.push(item);
      }
    }
    this.cinemaQueue = remaining;

    const activeItems = this.cinemaQueue.filter((item) => item.status === 'active');
    if (activeItems.length === 0) return;

    const ghostDuration = fastExit ? CINEMA_FAST_GHOST_MS : CINEMA_GHOST_MS;
    for (const item of activeItems) {
      item.status = 'exiting';
      // Zero class removal, zero remount, zero reflow: inner dolly/drift continue uninterrupted!
      if (fastExit) {
        item.outerEl.classList.add('is-exiting', 'is-fast-exit');
      } else {
        item.outerEl.classList.add('is-exiting');
      }
      const targetUid = item.uid;
      item.exitTimer = window.setTimeout(() => {
        item.exitTimer = null;
        item.outerEl.remove();
        this.cinemaQueue = this.cinemaQueue.filter((entry) => entry.uid !== targetUid);
        this.syncLyricsVisibility();
      }, ghostDuration);
    }
  }

  private applyCinemaLyricContent(idx: number, animate: boolean): void {
    if (this.lyricStyle !== 'cinema-focus') {
      this.clearCinemaLayers();
      return;
    }

    const nowPerf = performance.now();
    const isRapid =
      this.lastCinemaSwitchPerfMs > 0 &&
      nowPerf - this.lastCinemaSwitchPerfMs < CINEMA_RAPID_SWITCH_MS;
    this.lastCinemaSwitchPerfMs = nowPerf;

    if (!animate) {
      this.clearCinemaLayers();
      if (idx >= 0 && idx < this.lyrics.length) {
        const line = this.lyrics[idx];
        const cleanTrans =
          this.showTranslation && line.translation && line.translation.trim()
            ? line.translation.trim()
            : null;
        const item = this.createCinemaItem(line.text, cleanTrans, false);
        this.cinemaStage.appendChild(item.outerEl);
        this.cinemaQueue.push(item);
      }
      this.syncLyricsVisibility();
      return;
    }

    // Animated transition: keep existing active DOM node in place and trigger outer exit shell
    this.transitionActiveToExiting(isRapid);

    if (idx >= 0 && idx < this.lyrics.length) {
      const line = this.lyrics[idx];
      const cleanTrans =
        this.showTranslation && line.translation && line.translation.trim()
          ? line.translation.trim()
          : null;
      const item = this.createCinemaItem(line.text, cleanTrans, true);
      this.cinemaStage.appendChild(item.outerEl);
      this.cinemaQueue.push(item);
    }
    this.syncLyricsVisibility();
  }

  private syncLyricsVisibility(): void {
    const hasLine =
      this.active &&
      this.lyrics.length > 0 &&
      this.currentLineIdx >= 0 &&
      this.currentLineIdx < this.lyrics.length;
    this.hudContainer.classList.toggle(
      'is-visible',
      hasLine && this.lyricStyle === 'hud-horizon'
    );
    this.cinemaContainer.classList.toggle(
      'is-visible',
      (hasLine || this.cinemaQueue.length > 0) && this.lyricStyle === 'cinema-focus'
    );
    if (this.lyricStyle !== 'cinema-focus') {
      this.clearCinemaLayers();
    }
  }

  private applyLyricContent(idx: number, animate: boolean): void {
    const writeHud = (): void => {
      if (idx < 0 || idx >= this.lyrics.length) {
        this.hudPrimary.textContent = '';
        this.hudTrans.textContent = '';
        this.hudTrans.style.display = 'none';
        this.syncLyricsVisibility();
        return;
      }
      const line = this.lyrics[idx];
      const showTrans =
        this.showTranslation && Boolean(line.translation && line.translation.trim());
      const vw = Math.max(320, window.innerWidth || 1280);
      const stageW = Math.min(vw * 0.86, 1480);
      const baseFontPx = clamp(vw * 0.0205, 19, 28);
      const safeSingleLinePx = Math.max(200, Math.min(vw * 0.80, stageW) - 64);
      const hudLayout = solveLyricLineLayout(line.text, {
        fontFamily: HUD_SANS_FONT,
        baseFontPx,
        defaultLetterSpacingEm: 0.14,
        minLetterSpacingEm: 0.05,
        minFontScale: HUD_MIN_FONT_SCALE,
        safeSingleLinePx,
      });
      this.hudPrimary.classList.toggle('is-wrapped', hudLayout.wrapped);
      this.hudPrimary.style.setProperty('--hud-font-scale', hudLayout.fontScale.toFixed(3));
      this.hudPrimary.style.setProperty(
        '--hud-letter-spacing',
        `${hudLayout.letterSpacingEm.toFixed(3)}em`
      );
      this.hudPrimary.textContent = line.text;
      this.hudTrans.textContent = showTrans ? line.translation! : '';
      this.hudTrans.style.display = showTrans ? 'block' : 'none';
      this.syncLyricsVisibility();
    };

    if (this.switchTimer !== null) {
      window.clearTimeout(this.switchTimer);
      this.switchTimer = null;
    }

    if (this.lyricStyle === 'cinema-focus') {
      this.hudGroup.classList.remove('is-switching');
      this.applyCinemaLyricContent(idx, animate);
      return;
    }

    this.clearCinemaLayers();

    if (!animate || idx < 0 || this.lyricStyle !== 'hud-horizon') {
      this.hudGroup.classList.remove('is-switching');
      writeHud();
      return;
    }

    this.hudGroup.classList.add('is-switching');
    this.switchTimer = window.setTimeout(() => {
      this.switchTimer = null;
      writeHud();
      this.hudGroup.classList.remove('is-switching');
    }, LYRIC_SWITCH_MS);
  }

  private syncProgressUi(posMs: number, durMs: number): void {
    if (durMs > 0) {
      const pct = clamp((posMs / durMs) * 100, 0, 100);
      this.progressFill.style.width = `${pct.toFixed(2)}%`;
      this.timeEl.textContent = `${formatMs(posMs)} / ${formatMs(durMs)}`;
    } else if (this.smtc?.hasSession) {
      this.progressFill.style.width = '0%';
      this.timeEl.textContent = `${formatMs(posMs)} / --:--`;
    }
  }

  private syncLyricAtPosition(posMs: number, animate: boolean): void {
    if (this.lyricStyle === 'off' || this.lyrics.length === 0) return;
    const nextIdx = this.findActiveLyricIndex(posMs);
    if (nextIdx !== this.currentLineIdx) {
      const hadPrev = this.currentLineIdx >= 0;
      this.currentLineIdx = nextIdx;
      const shouldAnimate =
        this.lyricStyle === 'cinema-focus'
          ? animate && (hadPrev || nextIdx >= 0)
          : animate && hadPrev && nextIdx >= 0;
      this.applyLyricContent(nextIdx, shouldAnimate);
    }
  }

  updateFrame(
    dt: number,
    audioPlayingHint: boolean,
    audioSignalLevel = 0,
    choirSwell = 0,
    audioEnergy = 0
  ): void {
    if (this.disposed || !this.active) return;

    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.033) : 1 / 60;
    const targetSwell = clamp(choirSwell, 0, 1);
    const targetEnergy = clamp(audioEnergy, 0, 1.2);
    this.smoothLyricSwell +=
      (targetSwell - this.smoothLyricSwell) * (1 - Math.exp(-safeDt / CINEMA_SWELL_TAU_SEC));
    this.smoothLyricEnergy +=
      (targetEnergy - this.smoothLyricEnergy) * (1 - Math.exp(-safeDt / CINEMA_ENERGY_TAU_SEC));
    if (audioPlayingHint) {
      this.cinemaEnergyBaseline +=
        (clamp(this.smoothLyricEnergy, 0.14, 0.85) - this.cinemaEnergyBaseline) *
        (1 - Math.exp(-safeDt / CINEMA_BASELINE_TAU_SEC));
    }

    this.syncSeekableUi();
    const durMs = this.getEffectiveDurationMs();
    const realPosMs = this.getPositionMs(durMs, audioPlayingHint, audioSignalLevel);
    const displayPosMs =
      this.scrubbing && this.scrubPreviewMs !== null
        ? this.scrubPreviewMs
        : (this.stepSeekPendingMs ?? realPosMs);

    // Smooth 60fps progress bar & tabular clock
    this.syncProgressUi(displayPosMs, durMs);

    // Keep synced lyrics anchored to real playback position (never drift during preview drag)
    this.syncLyricAtPosition(realPosMs, !this.scrubbing);

    // Pass smoothed audio atmosphere directly via CSS custom properties (zero React re-renders, zero bounce)
    if (this.lyricStyle === 'cinema-focus') {
      const swellStr = clamp(this.smoothLyricSwell, 0, 1).toFixed(2);
      const energyStr = clamp(this.smoothLyricEnergy, 0, 1).toFixed(2);
      if (swellStr !== this.lastAppliedSwellStr) {
        this.lastAppliedSwellStr = swellStr;
        this.cinemaContainer.style.setProperty('--lyric-swell', swellStr);
      }
      if (energyStr !== this.lastAppliedEnergyStr) {
        this.lastAppliedEnergyStr = energyStr;
        this.cinemaContainer.style.setProperty('--lyric-energy', energyStr);
      }
    }
  }

  /**
   * Drives the rear giant ghost lyric (pure 3-axis translate3d, strictly 0° horizontal)
   * and 35% of the horizontal flare parallax from live 3D PerspectiveCamera kinematics.
   */
  updateCameraPerspective(dt: number, camera: THREE.PerspectiveCamera): void {
    if (this.disposed || !this.active || this.lyricStyle !== 'cinema-focus') {
      return;
    }

    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.033) : 1 / 60;

    camera.getWorldDirection(this.camFwd);
    const camYaw = Math.atan2(this.camFwd.x, -this.camFwd.z);
    const camPitch = Math.asin(clamp(this.camFwd.y, -0.95, 0.95));

    let deltaYaw = 0;
    let deltaPitch = 0;
    let forwardSpeed = 0;
    if (!this.hasPrevCamAngles) {
      this.prevCamYaw = camYaw;
      this.prevCamPitch = camPitch;
      this.prevCamPos.copy(camera.position);
      this.hasPrevCamAngles = true;
    } else {
      const rawDeltaYaw = shortestAngleDelta(camYaw, this.prevCamYaw);
      const rawDeltaPitch = camPitch - this.prevCamPitch;
      this.camPosDelta.subVectors(camera.position, this.prevCamPos);
      this.prevCamYaw = camYaw;
      this.prevCamPitch = camPitch;
      this.prevCamPos.copy(camera.position);
      // Hard-cut / glitch guard: never whip the ghost layer on a discontinuous jump
      if (
        Math.abs(rawDeltaYaw) <= GHOST_CUT_YAW_GUARD &&
        Math.abs(rawDeltaPitch) <= GHOST_CUT_PITCH_GUARD &&
        this.camPosDelta.length() <= GHOST_CUT_POS_GUARD
      ) {
        deltaYaw = rawDeltaYaw;
        deltaPitch = rawDeltaPitch;
        forwardSpeed = this.camPosDelta.dot(this.camFwd) / safeDt;
      }
    }

    // 1) Horizontal parallax (--ghost-tx): leaky integrator + tanh soft bound (±10vw)
    this.ghostAccX =
      (this.ghostAccX - deltaYaw * GHOST_YAW_GAIN) * Math.exp(-safeDt / GHOST_YAW_DECAY_TAU);
    this.smoothAccX +=
      (this.ghostAccX - this.smoothAccX) * (1 - Math.exp(-safeDt / 0.14));
    const txVw = GHOST_MAX_TX_VW * Math.tanh(this.smoothAccX / GHOST_MAX_TX_VW);

    // 2) Vertical parallax (--ghost-ty): leaky integrator + subtle pitch offset (±3.2vh)
    this.ghostAccY =
      (this.ghostAccY + deltaPitch * GHOST_PITCH_GAIN) *
      Math.exp(-safeDt / GHOST_PITCH_DECAY_TAU);
    const targetAccY = this.ghostAccY + (camPitch - GHOST_NEUTRAL_PITCH) * 2.4;
    this.smoothAccY +=
      (targetAccY - this.smoothAccY) * (1 - Math.exp(-safeDt / 0.16));
    const tyVh = GHOST_MAX_TY_VH * Math.tanh(this.smoothAccY / GHOST_MAX_TY_VH);

    // 3) Depth parallax (--ghost-tz): pitch + forward cruise momentum (±75px, zero tilt)
    const targetTzPx =
      (camPitch - GHOST_NEUTRAL_PITCH) * 180.0 + clamp(forwardSpeed, -40, 40) * 1.6;
    this.smoothTzPx +=
      (targetTzPx - this.smoothTzPx) * (1 - Math.exp(-safeDt / 0.32));
    const tzPx = GHOST_MAX_TZ_PX * Math.tanh(this.smoothTzPx / GHOST_MAX_TZ_PX);

    const txStr = `${txVw.toFixed(2)}vw`;
    const tyStr = `${tyVh.toFixed(2)}vh`;
    const tzStr = `${tzPx.toFixed(1)}px`;

    const style = this.cinemaContainer.style;
    if (txStr !== this.lastGhostTx) {
      this.lastGhostTx = txStr;
      style.setProperty('--ghost-tx', txStr);
    }
    if (tyStr !== this.lastGhostTy) {
      this.lastGhostTy = tyStr;
      style.setProperty('--ghost-ty', tyStr);
    }
    if (tzStr !== this.lastGhostTz) {
      this.lastGhostTz = tzStr;
      style.setProperty('--ghost-tz', tzStr);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearCinemaLayers();
    if (this.switchTimer !== null) {
      window.clearTimeout(this.switchTimer);
      this.switchTimer = null;
    }
    if (this.camFlashTimer !== null) {
      window.clearTimeout(this.camFlashTimer);
      this.camFlashTimer = null;
    }
    this.resetSeekState();
    this.progressHit.removeEventListener('pointerdown', this.handleProgressPointerDown);
    this.progressHit.removeEventListener('pointermove', this.handleProgressPointerMove);
    this.progressHit.removeEventListener('pointerleave', this.handleProgressPointerLeave);
    window.removeEventListener('pointermove', this.handleWindowPointerMove);
    window.removeEventListener('pointerup', this.handleWindowPointerUp);
    window.removeEventListener('pointercancel', this.handleWindowPointerCancel);
    this.coverImg.removeEventListener('error', this.handleCoverError);
    this.camBtn.removeEventListener('click', this.handleCamClick);
    this.camBtn.removeEventListener('contextmenu', this.handleCamContextMenu);
    this.hudRoot.remove();
    this.lyricsLayer.remove();
  }
}
