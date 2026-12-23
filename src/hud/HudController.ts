import type { BrowserLocalAudioProvider } from '../audio/BrowserLocalAudioProvider';
import { DEFAULT_WAVEFORM_BARS } from '../audio/waveformDecoder';
import type { AudioFrame, LoopMode, PlaybackState, TrackMetadata } from '../types/audio';
import type { CameraModeOverride } from '../types/tuning';
import { isTauriRuntime } from '../desktop/tauriBridge';
import { renderInputPromptHtml, type ActiveInputKind, type GlyphId } from '../ui/AcGlyphIcons';
import type { UiSoundEngine } from '../ui/UiSoundEngine';

export interface HudControllerOptions {
  onToggleTuning: () => boolean;
  onCycleCameraMode: (dir: 1 | -1) => void;
  onVisibilityChange?: (visible: boolean) => void;
  onImportFiles?: () => void;
  onImportFolder?: () => void;
  onToggleFullscreen?: () => void;
  autoHideHud?: boolean;
  uiSound?: UiSoundEngine;
  initialCameraMode?: CameraModeOverride;
}

const HUD_IDLE_DELAY_MS = 5000;

const LOOP_MODE_LABELS: Record<LoopMode, string> = {
  all: 'LOOP: ALL',
  one: 'LOOP: ONE',
  off: 'LOOP: OFF',
};

const CAMERA_MODE_BADGES: Record<CameraModeOverride, string> = {
  auto: 'CAM: AUTO CRUISE',
  'hero-diagonal': 'CAM: HERO DIAGONAL [LOCK]',
  'bar-low-rake': 'CAM: LOW RAKE [LOCK]',
  'crest-side-track': 'CAM: SIDE TRACK [LOCK]',
  'banked-orbit': 'CAM: BANKED ORBIT [LOCK]',
  'high-horizon': 'CAM: HIGH HORIZON [LOCK]',
};

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : `${value}`;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '00:00';
  }
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${pad2(minutes)}:${pad2(secs)}`;
}

const SVG_STATUS_PLAY =
  '<svg class="sw-track-status-icon" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1.2L8.8 5 2 8.8z"/></svg>';

const SVG_STATUS_PAUSE =
  '<svg class="sw-track-status-icon" viewBox="0 0 10 10" aria-hidden="true"><rect x="2" y="1.4" width="2.1" height="7.2"/><rect x="5.9" y="1.4" width="2.1" height="7.2"/></svg>';

function createPlaceholderPeaks(count = DEFAULT_WAVEFORM_BARS): Float32Array {
  const arr = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const t = count > 1 ? i / (count - 1) : 0.5;
    arr[i] = 0.14 + 0.1 * Math.sin(t * Math.PI);
  }
  return arr;
}

/**
 * AC7/8 Minimalist Frameless Music Player HUD:
 * - Top-left: | MUSIC PLAYER | + filter + vertical-hairline scrollable tracklist
 * - Upper mid-right: | Track Title | + static columnar waveform + progress bar + [PLAY MODE] + VOL + CAM badge
 * - Bottom: clickable minimalist hotkey hint strip with [F2 / ESC] OPTIONS 设置
 */
export class HudController {
  private readonly provider: BrowserLocalAudioProvider;
  private readonly options: HudControllerOptions;
  private readonly uiSound?: UiSoundEngine;

  private readonly root: HTMLDivElement;
  private readonly leftPanel: HTMLDivElement;
  private readonly nowPanel: HTMLDivElement;
  private readonly hintBar: HTMLDivElement;

  private readonly trackCountEl: HTMLSpanElement;
  private readonly tracklistEl: HTMLUListElement;
  private readonly nowTitleEl: HTMLHeadingElement;
  private readonly waveformWrap: HTMLDivElement;
  private readonly waveformCanvas: HTMLCanvasElement;
  private readonly waveformCtx: CanvasRenderingContext2D | null;
  private readonly progressHit: HTMLDivElement;
  private readonly progressFill: HTMLDivElement;
  private readonly progressHead: HTMLDivElement;
  private readonly timeCurEl: HTMLSpanElement;
  private readonly timeDurEl: HTMLSpanElement;
  private readonly loopBtn: HTMLButtonElement;
  private readonly orderBtn: HTMLButtonElement;
  private readonly volHitEl: HTMLDivElement;
  private readonly volFillEl: HTMLDivElement;
  private readonly volValEl: HTMLSpanElement;
  private readonly camBadgeBtn: HTMLButtonElement;
  private readonly camBadgeTextEl: HTMLSpanElement;
  private readonly tuneHintBtn: HTMLButtonElement;
  private readonly hintEntries: {
    action: string;
    btn: HTMLButtonElement;
    dot: HTMLSpanElement | null;
    keySlot: HTMLSpanElement;
    labelEl: Text;
    glyph: GlyphId | null;
    keyboardText: string;
    keyboardLabel: string;
    gamepadLabel?: string;
    keyboardOnly?: boolean;
  }[] = [];
  private readonly fileInput: HTMLInputElement;
  private readonly dropOverlay: HTMLDivElement;

  private readonly abortController = new AbortController();
  private unsubscribeTrack: (() => void) | null = null;
  private unsubscribeState: (() => void) | null = null;
  private unsubscribeWaveform: (() => void) | null = null;

  private waveformPeaks: Float32Array = createPlaceholderPeaks();
  private lastTrackId: string | null = null;
  private externalSourceLabel: string | null = null;
  private externalMode = false;
  private externalControls: {
    onTogglePlay: () => void;
    onPrevTrack: () => void;
    onNextTrack: () => void;
    onCalibrateSeek?: (deltaMs: number) => void;
  } | null = null;
  private lastPlaylistStructureKey = '';
  private playingIndex = -1;
  private cursorIndex = -1;
  private activeInputKind: ActiveInputKind = 'keyboard';
  private lastState: PlaybackState | null = null;
  private lastProgress = -1;
  private lastWaveformDirty = true;

  private hudVisible = true;
  private hiddenByAuto = false;
  private autoHideEnabled: boolean;
  private tuningOpen = false;
  private pointerOverInteractive = false;
  private idleTimer: number | null = null;

  private seekDragging = false;
  private volDragging = false;
  private dragDepth = 0;
  private camFlashTimer: number | null = null;
  private disposed = false;

  constructor(
    parent: HTMLElement,
    provider: BrowserLocalAudioProvider,
    options: HudControllerOptions
  ) {
    this.provider = provider;
    this.options = options;
    this.uiSound = options.uiSound;
    this.autoHideEnabled = options.autoHideHud === true;

    this.root = document.createElement('div');
    this.root.className = 'sw-hud';

    // -------------------------------------------------------------------------
    // 1) Top-Left: | MUSIC PLAYER | + Filter + Vertical-Rule Tracklist
    // -------------------------------------------------------------------------
    this.leftPanel = document.createElement('div');
    this.leftPanel.className = 'sw-left-panel';

    const playerTitle = document.createElement('h1');
    playerTitle.className = 'sw-player-title';
    playerTitle.textContent = 'MUSIC PLAYER';

    const filterRow = document.createElement('div');
    filterRow.className = 'sw-filter-row';
    filterRow.innerHTML =
      '<svg class="sw-filter-icon" viewBox="0 0 12 10" aria-hidden="true"><path d="M1 2h10M1 5h7M1 8h4"/></svg><span>ALL</span>';
    this.trackCountEl = document.createElement('span');
    this.trackCountEl.className = 'sw-track-count';
    this.trackCountEl.textContent = '00 / 00';
    filterRow.appendChild(this.trackCountEl);

    const listWrap = document.createElement('div');
    listWrap.className = 'sw-tracklist-wrap';
    this.tracklistEl = document.createElement('ul');
    this.tracklistEl.className = 'sw-tracklist';
    listWrap.appendChild(this.tracklistEl);

    this.leftPanel.append(playerTitle, filterRow, listWrap);
    this.root.appendChild(this.leftPanel);

    // -------------------------------------------------------------------------
    // 2) Upper Mid-Right: | Track Title | + Static Columnar Waveform + [PLAY MODE]
    // -------------------------------------------------------------------------
    this.nowPanel = document.createElement('div');
    this.nowPanel.className = 'sw-now-panel';

    this.nowTitleEl = document.createElement('h2');
    this.nowTitleEl.className = 'sw-now-title';
    this.nowTitleEl.textContent = 'NO TRACK LOADED';

    const waveformGroup = document.createElement('div');
    waveformGroup.className = 'sw-waveform-group';

    this.waveformWrap = document.createElement('div');
    this.waveformWrap.className = 'sw-envelope-wrap';
    this.waveformCanvas = document.createElement('canvas');
    this.waveformCanvas.className = 'sw-static-waveform';
    this.waveformCtx = this.waveformCanvas.getContext('2d');
    this.waveformWrap.appendChild(this.waveformCanvas);

    this.progressHit = document.createElement('div');
    this.progressHit.className = 'sw-progress-hit';
    const progressTrack = document.createElement('div');
    progressTrack.className = 'sw-progress-track';
    this.progressFill = document.createElement('div');
    this.progressFill.className = 'sw-progress-fill';
    this.progressHead = document.createElement('div');
    this.progressHead.className = 'sw-progress-head';
    progressTrack.append(this.progressFill, this.progressHead);
    this.progressHit.appendChild(progressTrack);

    waveformGroup.append(this.waveformWrap, this.progressHit);

    const timeRow = document.createElement('div');
    timeRow.className = 'sw-time-row';
    this.timeCurEl = document.createElement('span');
    this.timeCurEl.textContent = '00:00';
    this.timeDurEl = document.createElement('span');
    this.timeDurEl.textContent = '00:00';
    timeRow.append(this.timeCurEl, this.timeDurEl);

    const modeRow = document.createElement('div');
    modeRow.className = 'sw-mode-row';

    const playModeCol = document.createElement('div');
    playModeCol.className = 'sw-play-mode';
    const modeHeading = document.createElement('span');
    modeHeading.className = 'sw-mode-heading';
    modeHeading.textContent = '[PLAY MODE]';

    this.loopBtn = document.createElement('button');
    this.loopBtn.type = 'button';
    this.loopBtn.className = 'sw-mode-btn';
    this.loopBtn.dataset.action = 'loop';
    this.loopBtn.textContent = 'LOOP: ALL';

    this.orderBtn = document.createElement('button');
    this.orderBtn.type = 'button';
    this.orderBtn.className = 'sw-mode-btn';
    this.orderBtn.dataset.action = 'shuffle';
    this.orderBtn.textContent = 'IN ORDER';

    playModeCol.append(modeHeading, this.loopBtn, this.orderBtn);

    const rightMeta = document.createElement('div');
    rightMeta.className = 'sw-right-meta';

    const volGroup = document.createElement('div');
    volGroup.className = 'sw-volume-group';
    const volLabel = document.createElement('span');
    volLabel.className = 'sw-vol-label';
    volLabel.textContent = 'VOL';
    this.volHitEl = document.createElement('div');
    this.volHitEl.className = 'sw-vol-hit';
    this.volHitEl.setAttribute('role', 'slider');
    this.volHitEl.setAttribute('aria-label', 'Volume');
    const volTrack = document.createElement('div');
    volTrack.className = 'sw-vol-track';
    this.volFillEl = document.createElement('div');
    this.volFillEl.className = 'sw-vol-fill';
    volTrack.appendChild(this.volFillEl);
    this.volHitEl.appendChild(volTrack);
    this.volValEl = document.createElement('span');
    this.volValEl.className = 'sw-vol-val';
    this.volValEl.textContent = '80%';
    volGroup.append(volLabel, this.volHitEl, this.volValEl);

    this.camBadgeBtn = document.createElement('button');
    this.camBadgeBtn.type = 'button';
    this.camBadgeBtn.className = 'sw-cam-badge';
    this.camBadgeBtn.dataset.action = 'cam';
    const initCamMode = options.initialCameraMode ?? 'auto';
    this.camBadgeTextEl = document.createElement('span');
    this.camBadgeTextEl.textContent = CAMERA_MODE_BADGES[initCamMode];
    this.camBadgeBtn.classList.toggle('is-locked', initCamMode !== 'auto');
    this.camBadgeBtn.appendChild(this.camBadgeTextEl);

    rightMeta.append(volGroup, this.camBadgeBtn);
    modeRow.append(playModeCol, rightMeta);
    this.nowPanel.append(this.nowTitleEl, waveformGroup, timeRow, modeRow);
    this.root.appendChild(this.nowPanel);

    // -------------------------------------------------------------------------
    // 3) Bottom Minimalist Shortcut / Action Bar
    // -------------------------------------------------------------------------
    this.hintBar = document.createElement('div');
    this.hintBar.className = 'sw-hint-bar';

    const hints: readonly {
      action: string;
      key: string;
      label: string;
      gamepadLabel?: string;
      glyph: GlyphId | null;
      keyboardOnly?: boolean;
    }[] = [
      { action: 'toggle', key: '[Space]', label: '暂停/播放', gamepadLabel: '暂停/播放', glyph: 'confirm' },
      { action: 'track-step', key: '[↑/↓]', label: '选歌', gamepadLabel: '选歌', glyph: 'dpad-ud' },
      { action: 'confirm-track', key: '[Enter]', label: '播放选中', glyph: null, keyboardOnly: true },
      { action: 'seek-hint', key: '[←/→]', label: '快退/快进', glyph: 'lt-rt' },
      { action: 'loop', key: '[R]', label: '循环模式', glyph: 'action-x' },
      { action: 'shuffle', key: '[S]', label: '随机播放', glyph: 'action-y' },
      { action: 'load', key: '[O]', label: '导入音乐', glyph: null, keyboardOnly: true },
      { action: 'cam', key: '[C]', label: '相机模式', glyph: 'lb-rb' },
      { action: 'hide', key: '[H]', label: '隐藏UI', glyph: 'cancel' },
      { action: 'tune', key: '[F2 / ESC]', label: 'OPTIONS 设置', glyph: 'menu' },
    ];

    let tuneBtnRef: HTMLButtonElement | null = null;
    hints.forEach((item, idx) => {
      let dot: HTMLSpanElement | null = null;
      if (idx > 0) {
        dot = document.createElement('span');
        dot.className = 'sw-hint-dot';
        dot.textContent = '·';
        this.hintBar.appendChild(dot);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sw-hint-btn';
      btn.dataset.action = item.action;
      const keySlot = document.createElement('span');
      keySlot.className = 'sw-hint-key-slot';
      const labelEl = document.createTextNode(item.label);
      btn.append(keySlot, labelEl);
      this.hintBar.appendChild(btn);
      this.hintEntries.push({
        action: item.action,
        btn,
        dot,
        keySlot,
        labelEl,
        glyph: item.glyph,
        keyboardText: item.key,
        keyboardLabel: item.label,
        gamepadLabel: item.gamepadLabel,
        keyboardOnly: item.keyboardOnly,
      });
      if (item.action === 'tune') {
        tuneBtnRef = btn;
      }
    });
    this.tuneHintBtn = tuneBtnRef!;
    this.setInputIconKind('keyboard');
    this.root.appendChild(this.hintBar);

    // Hidden file input & full-window drag overlay
    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.multiple = true;
    this.fileInput.accept = '.mp3,.flac,.wav,.ogg,.m4a,.aac,audio/*';
    this.fileInput.style.display = 'none';

    this.dropOverlay = document.createElement('div');
    this.dropOverlay.className = 'sw-drop-overlay';
    const dropLabel = document.createElement('div');
    dropLabel.className = 'sw-drop-label';
    dropLabel.textContent = 'DROP AUDIO TO PLAY  ·  MP3 / FLAC / WAV';
    this.dropOverlay.appendChild(dropLabel);

    parent.append(this.root, this.fileInput, this.dropOverlay);

    this.renderTracklist();
    this.bindEvents();
    this.subscribeProvider();
    this.drawStaticWaveform();
    this.scheduleIdleHide();
  }

  private subscribeProvider(): void {
    this.unsubscribeTrack = this.provider.onTrackChange((track) => {
      this.handleTrackChange(track);
    });
    this.unsubscribeState = this.provider.onPlaybackStateChange((state) => {
      this.handleStateChange(state);
    });
    this.unsubscribeWaveform = this.provider.onWaveformReady((trackId, peaks) => {
      if (trackId === this.lastTrackId) {
        this.waveformPeaks = peaks;
        this.lastWaveformDirty = true;
      }
    });
  }

  private handleTrackChange(track: TrackMetadata | null): void {
    if (track) {
      if (this.externalSourceLabel === null) {
        this.nowTitleEl.textContent = track.title;
      }
      if (track.id !== this.lastTrackId) {
        this.lastTrackId = track.id;
        const cached = this.provider.getWaveformPeaks(track.id);
        this.waveformPeaks = cached ?? createPlaceholderPeaks();
        this.lastWaveformDirty = true;
      }
    } else {
      this.lastTrackId = null;
      if (this.externalSourceLabel === null) {
        this.nowTitleEl.textContent = 'NO TRACK LOADED';
      }
      this.waveformPeaks = createPlaceholderPeaks();
      this.lastWaveformDirty = true;
    }
    this.renderTracklist();
    this.updateDynamicHints();
  }

  setExternalMode(
    active: boolean,
    controls?: {
      onTogglePlay: () => void;
      onPrevTrack: () => void;
      onNextTrack: () => void;
      onCalibrateSeek?: (deltaMs: number) => void;
    }
  ): void {
    this.externalMode = active;
    this.externalControls = active ? (controls ?? null) : null;
    this.root.classList.toggle('is-external-mode', active);
    this.setInputIconKind(this.activeInputKind);
  }

  setExternalSourceDisplay(label: string | null): void {
    this.externalSourceLabel = label;
    if (label !== null) {
      this.nowTitleEl.textContent = label;
    } else {
      const tracks = this.provider.getPlaylist();
      const idx = this.lastState?.trackIndex ?? 0;
      const track = tracks[idx];
      this.nowTitleEl.textContent = track ? track.title : 'NO TRACK LOADED';
    }
  }

  private handleStateChange(state: PlaybackState): void {
    this.lastState = state;
    this.timeCurEl.textContent = formatTime(state.currentTimeSec);
    this.timeDurEl.textContent = formatTime(state.durationSec);
    this.loopBtn.textContent = LOOP_MODE_LABELS[state.loopMode];
    this.orderBtn.textContent = state.shuffle ? 'SHUFFLE' : 'IN ORDER';
    this.trackCountEl.textContent =
      state.trackCount > 0
        ? `${pad2(state.trackIndex + 1)} / ${pad2(state.trackCount)}`
        : '00 / 00';

    if (!this.volDragging) {
      this.updateVolumeUi(state.volume);
    }

    const progress =
      state.durationSec > 0 ? clamp(state.currentTimeSec / state.durationSec, 0, 1) : 0;
    if (Math.abs(progress - this.lastProgress) > 0.001) {
      this.lastProgress = progress;
      this.lastWaveformDirty = true;
      this.updateProgressBar(progress);
    }

    this.renderTracklist();
    this.updateDynamicHints();
  }

  private updateVolumeUi(volume: number): void {
    const pct = Math.round(clamp(volume, 0, 1) * 100);
    this.volFillEl.style.width = `${pct}%`;
    this.volValEl.textContent = `${pct}%`;
  }

  private updateProgressBar(progress: number): void {
    const pct = `${(clamp(progress, 0, 1) * 100).toFixed(2)}%`;
    this.progressFill.style.width = pct;
    this.progressHead.style.left = pct;
  }

  private renderTracklist(): void {
    const tracks = this.provider.getPlaylist();

    if (tracks.length === 0) {
      this.playingIndex = -1;
      this.cursorIndex = -1;
    } else {
      const nextPlaying = clamp(this.lastState?.trackIndex ?? 0, 0, tracks.length - 1);
      const shouldFollow =
        this.cursorIndex < 0 ||
        this.cursorIndex >= tracks.length ||
        this.cursorIndex === this.playingIndex;
      this.playingIndex = nextPlaying;
      if (shouldFollow) {
        this.cursorIndex = nextPlaying;
      } else {
        this.cursorIndex = clamp(this.cursorIndex, 0, tracks.length - 1);
      }
    }

    const structureKey = tracks.map((t) => `${t.id}:${t.title}`).join(';');
    if (structureKey !== this.lastPlaylistStructureKey) {
      this.lastPlaylistStructureKey = structureKey;
      this.tracklistEl.textContent = '';

      if (tracks.length === 0) {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sw-track-empty';
        btn.dataset.action = 'load';
        btn.textContent = 'DROP AUDIO OR [O] IMPORT';
        li.appendChild(btn);
        this.tracklistEl.appendChild(li);
        return;
      }

      tracks.forEach((track, idx) => {
        const li = document.createElement('li');
        li.className = 'sw-track-item';
        li.dataset.trackIndex = String(idx);

        const status = document.createElement('span');
        status.className = 'sw-track-status';
        status.setAttribute('aria-hidden', 'true');

        const label = document.createElement('span');
        label.className = 'sw-track-label';
        label.textContent = track.title;

        li.append(status, label);
        li.title =
          track.artist && track.artist !== 'LOCAL AUDIO'
            ? `${track.artist} — ${track.title}`
            : track.title;
        this.tracklistEl.appendChild(li);
      });
    }

    this.syncTracklistStates();
  }

  private syncTracklistStates(): void {
    const isPlaying = this.lastState?.isPlaying === true;
    const items = this.tracklistEl.querySelectorAll<HTMLLIElement>('li.sw-track-item');
    items.forEach((li) => {
      const idx = Number(li.dataset.trackIndex);
      const isCursor = idx === this.cursorIndex;
      const isCurrent = idx === this.playingIndex;
      li.classList.toggle('is-cursor', isCursor);
      li.classList.toggle('is-playing', isCurrent);
      const statusEl = li.querySelector<HTMLSpanElement>('.sw-track-status');
      if (statusEl) {
        if (isCurrent) {
          statusEl.innerHTML = isPlaying ? SVG_STATUS_PLAY : SVG_STATUS_PAUSE;
        } else if (statusEl.childNodes.length > 0) {
          statusEl.textContent = '';
        }
      }
    });
  }

  private scrollCursorIntoView(smooth: boolean): void {
    if (this.cursorIndex < 0) return;
    const target = this.tracklistEl.querySelector<HTMLElement>(
      `li.sw-track-item[data-track-index="${this.cursorIndex}"]`
    );
    target?.scrollIntoView({
      block: 'nearest',
      behavior: smooth ? 'smooth' : 'auto',
    });
  }

  private resetCursorToPlaying(scrollSmooth: boolean): void {
    this.cursorIndex = this.playingIndex;
    this.syncTracklistStates();
    this.updateDynamicHints();
    this.scrollCursorIntoView(scrollSmooth);
  }

  moveTrackCursor(dir: 1 | -1): void {
    if (this.disposed || this.tuningOpen || !this.hudVisible) return;
    this.wakeHud();
    const tracks = this.provider.getPlaylist();
    if (tracks.length === 0) return;
    const base =
      this.cursorIndex >= 0 && this.cursorIndex < tracks.length
        ? this.cursorIndex
        : Math.max(0, this.playingIndex);
    const next = (base + dir + tracks.length) % tracks.length;
    if (next === this.cursorIndex) return;
    this.cursorIndex = next;
    this.uiSound?.playHover();
    this.syncTracklistStates();
    this.scrollCursorIntoView(true);
    this.updateDynamicHints();
  }

  confirmTrackCursor(): void {
    if (this.disposed || this.tuningOpen) return;
    const tracks = this.provider.getPlaylist();
    if (tracks.length === 0) return;

    // Never switch to an unseen cursor while HUD is hidden
    if (!this.hudVisible) {
      this.uiSound?.playConfirm();
      void this.provider.togglePlay();
      return;
    }

    this.wakeHud();
    if (
      this.cursorIndex >= 0 &&
      this.cursorIndex < tracks.length &&
      this.cursorIndex !== this.playingIndex
    ) {
      this.uiSound?.playConfirm();
      this.playingIndex = this.cursorIndex;
      this.syncTracklistStates();
      this.updateDynamicHints();
      void this.provider.selectTrack(this.cursorIndex);
    } else {
      this.uiSound?.playConfirm();
      void this.provider.togglePlay();
    }
  }

  /**
   * 渲染 AC 风格横向静态细密柱状整曲波形进度条（未播半透明淡蓝白，已播高亮纯白）。
   */
  private drawStaticWaveform(): void {
    const ctx = this.waveformCtx;
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, this.waveformWrap.clientWidth);
    const height = Math.max(1, this.waveformWrap.clientHeight);
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);

    if (this.waveformCanvas.width !== targetW || this.waveformCanvas.height !== targetH) {
      this.waveformCanvas.width = targetW;
      this.waveformCanvas.height = targetH;
      this.lastWaveformDirty = true;
    }

    if (!this.lastWaveformDirty) {
      return;
    }
    this.lastWaveformDirty = false;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const peaks = this.waveformPeaks;
    const count = peaks.length;
    if (count === 0) return;

    const progress = this.lastProgress > 0 ? this.lastProgress : 0;
    const slot = width / count;
    const barW = Math.max(1.5, Math.min(3.0, slot * 0.56));
    const maxBarH = height - 2;

    ctx.shadowBlur = 0;
    for (let i = 0; i < count; i += 1) {
      const barFrac = (i + 0.5) / count;
      if (barFrac <= progress) continue;
      const amp = clamp(peaks[i], 0.08, 1.0);
      const barH = Math.max(3, amp * maxBarH);
      const x = i * slot + (slot - barW) * 0.5;
      const y = height - barH;
      ctx.fillStyle = 'rgba(200, 224, 255, 0.34)';
      ctx.fillRect(x, y, barW, barH);
    }

    ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
    ctx.shadowColor = 'rgba(124, 232, 255, 0.55)';
    ctx.shadowBlur = 5;
    for (let i = 0; i < count; i += 1) {
      const barFrac = (i + 0.5) / count;
      if (barFrac > progress) continue;
      const amp = clamp(peaks[i], 0.08, 1.0);
      const barH = Math.max(3, amp * maxBarH);
      const x = i * slot + (slot - barW) * 0.5;
      const y = height - barH;
      ctx.fillRect(x, y, barW, barH);
    }
    ctx.shadowBlur = 0;
  }

  updateVisuals(_frame: AudioFrame): void {
    if (this.disposed) return;
    if (this.hudVisible && !this.hiddenByAuto && !this.tuningOpen) {
      this.drawStaticWaveform();
    }
  }

  setCameraMode(mode: CameraModeOverride): void {
    this.camBadgeTextEl.textContent = CAMERA_MODE_BADGES[mode] ?? 'CAM: AUTO CRUISE';
    this.camBadgeBtn.classList.toggle('is-locked', mode !== 'auto');
    this.camBadgeBtn.classList.add('is-flash');
    if (this.camFlashTimer !== null) {
      window.clearTimeout(this.camFlashTimer);
    }
    this.camFlashTimer = window.setTimeout(() => {
      this.camBadgeBtn.classList.remove('is-flash');
      this.camFlashTimer = null;
    }, 240);
  }

  setInputIconKind(kind: ActiveInputKind): void {
    this.activeInputKind = kind;
    const isGamepad = kind !== 'keyboard';
    const ext = this.externalMode;
    for (const entry of this.hintEntries) {
      let hidden = Boolean(entry.keyboardOnly && isGamepad);
      if (ext) {
        if (
          entry.action === 'track-step' ||
          entry.action === 'confirm-track' ||
          entry.action === 'loop' ||
          entry.action === 'shuffle' ||
          entry.action === 'load'
        ) {
          hidden = true;
        }
      }
      entry.btn.classList.toggle('is-hidden-item', hidden);
      entry.dot?.classList.toggle('is-hidden-item', hidden);
      if (hidden) continue;

      if (ext && entry.action === 'seek-hint') {
        entry.keySlot.innerHTML = renderInputPromptHtml(kind, 'dpad-lr', '[←/→]');
        entry.labelEl.textContent = '上一首/下一首';
      } else {
        if (entry.glyph) {
          entry.keySlot.innerHTML = renderInputPromptHtml(kind, entry.glyph, entry.keyboardText);
        } else {
          entry.keySlot.innerHTML = `<span class="sw-hint-key">${entry.keyboardText}</span>`;
        }
        entry.labelEl.textContent =
          isGamepad && entry.gamepadLabel ? entry.gamepadLabel : entry.keyboardLabel;
      }
    }
    this.updateDynamicHints();
  }

  private updateDynamicHints(): void {
    if (this.externalMode) {
      const toggleEntry = this.hintEntries.find((e) => e.action === 'toggle');
      if (toggleEntry) {
        toggleEntry.labelEl.textContent = '暂停/播放';
      }
      return;
    }
    const isGamepad = this.activeInputKind !== 'keyboard';
    const hasTracks = this.provider.getPlaylist().length > 0;
    const cursorOnOther =
      hasTracks && this.cursorIndex >= 0 && this.cursorIndex !== this.playingIndex;

    const toggleEntry = this.hintEntries.find((e) => e.action === 'toggle');
    if (toggleEntry) {
      toggleEntry.labelEl.textContent =
        isGamepad && cursorOnOther ? '播放选中' : '暂停/播放';
    }
  }

  setAutoHideEnabled(enabled: boolean): void {
    this.autoHideEnabled = enabled;
    if (!enabled) {
      this.hiddenByAuto = false;
      this.applyVisibility();
    } else {
      this.scheduleIdleHide();
    }
  }

  setTuningPanelOpen(open: boolean): void {
    this.tuningOpen = open;
    this.root.classList.toggle('is-options-open', open);
    this.tuneHintBtn.classList.toggle('is-active', open);
    if (open) {
      this.hiddenByAuto = false;
      this.clearIdleTimer();
      this.applyVisibility();
    } else {
      this.lastWaveformDirty = true;
      this.scheduleIdleHide();
    }
  }

  setTuningActive(active: boolean): void {
    this.tuneHintBtn.classList.toggle('is-active', active);
  }

  setDropOverlayActive(active: boolean): void {
    this.dropOverlay.classList.toggle('is-active', active);
  }

  private bindEvents(): void {
    const signal = this.abortController.signal;

    window.addEventListener('keydown', this.handleKeyDown, { signal });
    window.addEventListener('mousemove', this.handleUserActivity, { signal, passive: true });
    window.addEventListener('mousedown', this.handleUserActivity, { signal, passive: true });
    window.addEventListener('resize', this.handleResize, { signal });

    if (!isTauriRuntime()) {
      window.addEventListener('dragenter', this.handleDragEnter, { signal });
      window.addEventListener('dragover', this.handleDragOver, { signal });
      window.addEventListener('dragleave', this.handleDragLeave, { signal });
      window.addEventListener('drop', this.handleDrop, { signal });
    }

    window.addEventListener('pointermove', this.handleWindowPointerMove, { signal });
    window.addEventListener('pointerup', this.handleWindowPointerUp, { signal });
    window.addEventListener('pointercancel', this.handleWindowPointerUp, { signal });

    this.root.addEventListener('click', this.handleClick, { signal });
    this.root.addEventListener('contextmenu', this.handleRootContextMenu, { signal });
    this.camBadgeBtn.addEventListener('click', this.handleCamBadgeClick, { signal });
    this.camBadgeBtn.addEventListener('contextmenu', this.handleCamBadgeContextMenu, { signal });
    this.tracklistEl.addEventListener('pointerover', this.handleTrackHover, { signal });
    this.waveformWrap.addEventListener('pointerdown', this.handleWaveformPointerDown, { signal });
    this.progressHit.addEventListener('pointerdown', this.handleWaveformPointerDown, { signal });
    this.volHitEl.addEventListener('pointerdown', this.handleVolPointerDown, { signal });
    this.fileInput.addEventListener('change', this.handleFileInputChange, { signal });

    for (const el of [this.leftPanel, this.nowPanel, this.hintBar]) {
      el.addEventListener('pointerenter', this.handleInteractiveEnter, { signal });
      el.addEventListener('pointerleave', this.handleInteractiveLeave, { signal });
    }
  }

  private readonly handleResize = (): void => {
    this.lastWaveformDirty = true;
  };

  private readonly handleUserActivity = (): void => {
    this.wakeHud();
  };

  private readonly handleInteractiveEnter = (): void => {
    this.pointerOverInteractive = true;
    this.wakeHud();
  };

  private readonly handleInteractiveLeave = (): void => {
    this.pointerOverInteractive = false;
    this.wakeHud();
  };

  private readonly handleTrackHover = (event: PointerEvent): void => {
    if (this.tuningOpen) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const item = target.closest<HTMLElement>('li[data-track-index]');
    if (item && !item.classList.contains('is-cursor')) {
      this.uiSound?.playHover();
    }
  };

  private readonly handleCamBadgeClick = (event: MouseEvent): void => {
    if (this.tuningOpen) return;
    event.stopPropagation();
    this.camBadgeBtn.blur();
    this.uiSound?.playTab();
    this.options.onCycleCameraMode(1);
  };

  private readonly handleCamBadgeContextMenu = (event: MouseEvent): void => {
    if (this.tuningOpen) return;
    event.preventDefault();
    event.stopPropagation();
    this.camBadgeBtn.blur();
    this.uiSound?.playTab();
    this.options.onCycleCameraMode(-1);
  };

  private readonly handleRootContextMenu = (event: MouseEvent): void => {
    if (this.tuningOpen) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const loadBtn = target.closest<HTMLButtonElement>('button[data-action="load"]');
    if (loadBtn && this.options.onImportFolder) {
      event.preventDefault();
      event.stopPropagation();
      loadBtn.blur();
      this.uiSound?.playConfirm();
      this.options.onImportFolder();
    }
  };

  private readonly handleClick = (event: MouseEvent): void => {
    if (this.tuningOpen) return;
    const target = event.target;
    if (!(target instanceof Element)) return;

    const trackItem = target.closest<HTMLElement>('li[data-track-index]');
    if (trackItem && this.tracklistEl.contains(trackItem)) {
      const idx = Number(trackItem.dataset.trackIndex);
      if (Number.isInteger(idx)) {
        this.cursorIndex = idx;
        this.playingIndex = idx;
        this.syncTracklistStates();
        this.updateDynamicHints();
        this.uiSound?.playConfirm();
        void this.provider.selectTrack(idx);
      }
      return;
    }

    const btn = target.closest<HTMLButtonElement>('button[data-action]');
    if (!btn || !this.root.contains(btn)) return;
    btn.blur();

    switch (btn.dataset.action) {
      case 'toggle':
        if (this.externalMode && this.externalControls) {
          this.uiSound?.playConfirm();
          this.externalControls.onTogglePlay();
        } else if (this.activeInputKind !== 'keyboard') {
          this.confirmTrackCursor();
        } else {
          this.uiSound?.playConfirm();
          void this.provider.togglePlay();
        }
        break;
      case 'track-step':
        this.moveTrackCursor(1);
        break;
      case 'confirm-track':
        this.confirmTrackCursor();
        break;
      case 'seek-hint':
        if (this.externalMode && this.externalControls) {
          this.uiSound?.playHover();
          this.externalControls.onNextTrack();
        } else {
          this.uiSound?.playAdjust();
          this.seekBy(5);
        }
        break;
      case 'loop':
        this.uiSound?.playAdjust();
        this.provider.cycleLoopMode();
        break;
      case 'shuffle':
        this.uiSound?.playAdjust();
        this.provider.toggleShuffle();
        break;
      case 'load':
        this.uiSound?.playConfirm();
        if (this.options.onImportFiles) {
          this.options.onImportFiles();
        } else {
          this.fileInput.click();
        }
        break;
      case 'cam':
        this.uiSound?.playTab();
        this.options.onCycleCameraMode(1);
        break;
      case 'hide':
        this.uiSound?.playBack();
        this.toggleHudVisibility();
        break;
      case 'tune':
        this.options.onToggleTuning();
        break;
      default:
        break;
    }
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (this.disposed || event.defaultPrevented) return;

    const target = event.target;
    if (target instanceof HTMLElement) {
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        return;
      }
    }
    if (event.altKey && event.code === 'Enter') {
      if (event.repeat) return;
      event.preventDefault();
      this.toggleFullscreen();
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    // While | OPTIONS | is open, only allow Space (play/pause) & F11 (fullscreen)
    if (this.tuningOpen) {
      if (event.code === 'Space' && !event.repeat) {
        event.preventDefault();
        if (this.externalMode && this.externalControls) {
          this.externalControls.onTogglePlay();
        } else {
          void this.provider.togglePlay();
        }
      } else if (event.code === 'F11' && !event.repeat) {
        event.preventDefault();
        this.toggleFullscreen();
      }
      return;
    }

    if (event.code === 'ArrowUp' || event.code === 'ArrowDown') {
      event.preventDefault();
      if (this.externalMode || !this.hudVisible) {
        return;
      }
      this.moveTrackCursor(event.code === 'ArrowUp' ? -1 : 1);
      return;
    }

    this.wakeHud();

    if (event.code === 'KeyC' || event.key === 'c' || event.key === 'C') {
      if (event.repeat) return;
      event.preventDefault();
      this.uiSound?.playTab();
      this.options.onCycleCameraMode(event.shiftKey ? -1 : 1);
      return;
    }

    switch (event.code) {
      case 'Space':
        if (event.repeat) return;
        event.preventDefault();
        if (this.externalMode && this.externalControls) {
          this.uiSound?.playConfirm();
          this.externalControls.onTogglePlay();
        } else {
          void this.provider.togglePlay();
        }
        break;
      case 'Enter':
        if (event.repeat) return;
        event.preventDefault();
        if (this.externalMode && this.externalControls) {
          this.uiSound?.playConfirm();
          this.externalControls.onTogglePlay();
        } else {
          this.confirmTrackCursor();
        }
        break;
      case 'ArrowLeft':
        event.preventDefault();
        if (this.externalMode && this.externalControls) {
          if (event.shiftKey) {
            this.externalControls.onCalibrateSeek?.(-2000);
          } else {
            if (event.repeat) return;
            this.uiSound?.playHover();
            this.externalControls.onPrevTrack();
          }
        } else {
          this.uiSound?.playAdjust();
          this.seekBy(-5);
        }
        break;
      case 'ArrowRight':
        event.preventDefault();
        if (this.externalMode && this.externalControls) {
          if (event.shiftKey) {
            this.externalControls.onCalibrateSeek?.(2000);
          } else {
            if (event.repeat) return;
            this.uiSound?.playHover();
            this.externalControls.onNextTrack();
          }
        } else {
          this.uiSound?.playAdjust();
          this.seekBy(5);
        }
        break;
      case 'KeyR':
        if (event.repeat || this.externalMode) return;
        event.preventDefault();
        this.uiSound?.playAdjust();
        this.provider.cycleLoopMode();
        break;
      case 'KeyS':
        if (event.repeat || this.externalMode) return;
        event.preventDefault();
        this.uiSound?.playAdjust();
        this.provider.toggleShuffle();
        break;
      case 'KeyO':
        if (event.repeat || this.externalMode) return;
        event.preventDefault();
        this.uiSound?.playConfirm();
        if (event.shiftKey && this.options.onImportFolder) {
          this.options.onImportFolder();
        } else if (this.options.onImportFiles) {
          this.options.onImportFiles();
        } else {
          this.fileInput.click();
        }
        break;
      case 'KeyH':
        if (event.repeat) return;
        event.preventDefault();
        this.uiSound?.playBack();
        this.toggleHudVisibility();
        break;
      case 'F2':
      case 'Escape':
        if (event.repeat) return;
        event.preventDefault();
        this.options.onToggleTuning();
        break;
      case 'F11':
        if (event.repeat) return;
        event.preventDefault();
        this.toggleFullscreen();
        break;
      default:
        break;
    }
  };

  private readonly handleWaveformPointerDown = (event: PointerEvent): void => {
    if (this.tuningOpen || !this.lastState || !this.lastState.canSeek) return;
    this.seekDragging = true;
    this.seekFromClientX(event.clientX);
  };

  private readonly handleVolPointerDown = (event: PointerEvent): void => {
    if (this.tuningOpen) return;
    this.volDragging = true;
    this.volumeFromClientX(event.clientX);
  };

  private readonly handleWindowPointerMove = (event: PointerEvent): void => {
    if (this.seekDragging) {
      this.seekFromClientX(event.clientX);
    } else if (this.volDragging) {
      this.volumeFromClientX(event.clientX);
    }
  };

  private readonly handleWindowPointerUp = (): void => {
    this.seekDragging = false;
    this.volDragging = false;
  };

  private seekFromClientX(clientX: number): void {
    const state = this.lastState;
    if (!state || state.durationSec <= 0) return;
    const rect = this.progressHit.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = clamp((clientX - rect.left) / rect.width, 0, 1);
    this.lastProgress = frac;
    this.lastWaveformDirty = true;
    this.updateProgressBar(frac);
    void this.provider.seek(frac * state.durationSec);
  }

  private volumeFromClientX(clientX: number): void {
    const rect = this.volHitEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = clamp((clientX - rect.left) / rect.width, 0, 1);
    this.updateVolumeUi(frac);
    this.uiSound?.playAdjust();
    void this.provider.setVolume(frac);
  }

  seekBy(deltaSec: number): void {
    const state = this.lastState;
    if (!state || !state.canSeek) return;
    const next = Math.max(0, state.currentTimeSec + deltaSec);
    void this.provider.seek(next);
  }

  private readonly handleFileInputChange = (): void => {
    const files = this.fileInput.files ? Array.from(this.fileInput.files) : [];
    this.fileInput.value = '';
    if (files.length > 0) {
      void this.provider.addFiles(files, true);
    }
  };

  private readonly handleDragEnter = (event: DragEvent): void => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    this.dragDepth += 1;
    this.dropOverlay.classList.add('is-active');
  };

  private readonly handleDragOver = (event: DragEvent): void => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  private readonly handleDragLeave = (event: DragEvent): void => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    this.dragDepth = Math.max(0, this.dragDepth - 1);
    if (this.dragDepth === 0) {
      this.dropOverlay.classList.remove('is-active');
    }
  };

  private readonly handleDrop = (event: DragEvent): void => {
    if (!event.dataTransfer?.files || event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    this.dragDepth = 0;
    this.dropOverlay.classList.remove('is-active');
    const files = Array.from(event.dataTransfer.files);
    void this.provider.addFiles(files, true);
  };

  toggleHudVisibility(): void {
    this.hudVisible = !this.hudVisible;
    this.hiddenByAuto = false;
    this.applyVisibility();
    if (this.hudVisible) {
      this.resetCursorToPlaying(false);
      this.lastWaveformDirty = true;
      this.scheduleIdleHide();
    } else {
      this.clearIdleTimer();
    }
  }

  private toggleFullscreen(): void {
    if (this.options.onToggleFullscreen) {
      this.options.onToggleFullscreen();
      return;
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {
        // Ignore exit fullscreen error
      });
    } else {
      void document.documentElement.requestFullscreen().catch(() => {
        // Ignore enter fullscreen error
      });
    }
  }

  private wakeHud(): void {
    if (this.hiddenByAuto) {
      this.hiddenByAuto = false;
      this.applyVisibility();
    }
    this.scheduleIdleHide();
  }

  private scheduleIdleHide(): void {
    this.clearIdleTimer();
    if (!this.autoHideEnabled || !this.hudVisible || this.tuningOpen || this.pointerOverInteractive) {
      return;
    }
    this.idleTimer = window.setTimeout(() => {
      if (
        this.autoHideEnabled &&
        this.hudVisible &&
        !this.tuningOpen &&
        !this.pointerOverInteractive
      ) {
        this.hiddenByAuto = true;
        this.applyVisibility();
      }
    }, HUD_IDLE_DELAY_MS);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private applyVisibility(): void {
    const hidden = !this.hudVisible || this.hiddenByAuto;
    this.root.classList.toggle('is-hidden', hidden);
    this.options.onVisibilityChange?.(!hidden);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearIdleTimer();
    if (this.camFlashTimer !== null) {
      window.clearTimeout(this.camFlashTimer);
      this.camFlashTimer = null;
    }
    this.abortController.abort();
    this.unsubscribeTrack?.();
    this.unsubscribeState?.();
    this.unsubscribeWaveform?.();
    this.unsubscribeTrack = null;
    this.unsubscribeState = null;
    this.unsubscribeWaveform = null;
    this.root.remove();
    this.fileInput.remove();
    this.dropOverlay.remove();
  }
}
