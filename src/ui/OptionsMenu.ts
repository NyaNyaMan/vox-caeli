import {
  applyVisualPresetParams,
  ATMOSPHERE_PRESETS,
  cloneParams,
  DEFAULT_PRESET_NAME,
  getPresetByName,
  loadStoredTuning,
  parseTuningJson,
  resetStoredTuning,
  saveStoredTuning,
  serializeTuningJson,
} from '../tuning/presets';
import {
  isTauriRuntime,
  type AudioProcessInfo,
  type LyricsCandidate,
  type UpdateCheckResult,
} from '../desktop/tauriBridge';
import type {
  AudioInputSource,
  CameraModeOverride,
  CamSwitchStyle,
  ColorPalette,
  DatumMode,
  DensityPreset,
  ExternalLyricStyle,
  InputIconMode,
  LensFlareMode,
  VisualTuningParams,
} from '../types/tuning';
import { renderInputPromptHtml, type ActiveInputKind, type GlyphId } from './AcGlyphIcons';
import type { UiSoundEngine } from './UiSoundEngine';

export interface OptionsMenuOptions {
  onChange?: (params: VisualTuningParams) => void;
  onNextShot?: () => void;
  onToggleFullscreen?: (fullscreen: boolean) => void;
  onRefreshAudioProcesses?: () => Promise<AudioProcessInfo[]>;
  onSelectLyricCandidate?: (candidateId: number) => void;
  onRefreshLyrics?: () => void;
  onCheckForUpdates?: () => Promise<UpdateCheckResult>;
  onOpenReleaseUrl?: (url: string) => Promise<boolean>;
  initialFullscreen?: boolean;
  initialVisible?: boolean;
}

type TabId = 'VISUALS' | 'COLOR' | 'AUDIO' | 'CAMERA' | 'PRESETS' | 'SYSTEM';

const TABS: readonly TabId[] = ['VISUALS', 'COLOR', 'AUDIO', 'CAMERA', 'PRESETS', 'SYSTEM'];

type ChangeListener = (params: VisualTuningParams) => void;
type VisibilityListener = (visible: boolean) => void;

type RowDef =
  | {
      kind: 'group';
      title: string;
    }
  | {
      kind: 'slider';
      key: keyof Omit<
        VisualTuningParams,
        | 'palette'
        | 'showSpectrumBars'
        | 'datumMode'
        | 'density'
        | 'cameraMode'
        | 'camSwitchStyle'
        | 'showSandboxFrame'
        | 'fpsCap'
        | 'autoHideHud'
        | 'uiSoundEnabled'
        | 'inputIconMode'
        | 'audioInputSource'
        | 'externalProcessName'
        | 'externalLyricStyle'
        | 'lyricShowTranslation'
        | 'lensFlareMode'
      >;
      label: string;
      desc: string;
      min: number;
      max: number;
      step: number;
      decimals?: number;
      unit?: string;
    }
  | {
      kind: 'toggle';
      key:
        | 'showSpectrumBars'
        | 'showSandboxFrame'
        | 'autoHideHud'
        | 'uiSoundEnabled'
        | 'lyricShowTranslation';
      label: string;
      desc: string;
      onLabel?: string;
      offLabel?: string;
    }
  | {
      kind: 'selector';
      label: string;
      desc: string;
      getValue: () => string;
      getDisplay: () => string;
      cycle: (dir: 1 | -1) => void;
      resetKey?: keyof VisualTuningParams;
    }
  | {
      kind: 'color';
      paletteKey: keyof ColorPalette;
      label: string;
      desc: string;
    }
  | {
      kind: 'action';
      label: string;
      desc: string;
      tag: string;
      getTag?: () => string;
      getDesc?: () => string;
      compactTag?: boolean;
      danger?: boolean;
      run: () => void;
    }
  | {
      kind: 'readonly';
      label: string;
      desc: string;
      value: string;
    };

const CAMERA_MODE_LIST: readonly { value: CameraModeOverride; label: string }[] = [
  { value: 'auto', label: '自动巡航' },
  { value: 'hero-diagonal', label: '低空斜切' },
  { value: 'bar-low-rake', label: '贴浪掠过' },
  { value: 'crest-side-track', label: '侧向追踪' },
  { value: 'banked-orbit', label: '压坡盘旋' },
  { value: 'high-horizon', label: '高空俯瞰' },
];

const CAM_SWITCH_LIST: readonly { value: CamSwitchStyle; label: string }[] = [
  { value: 'cut', label: '硬切' },
  { value: 'glide', label: '平滑过渡' },
];

const DATUM_MODE_LIST: readonly { value: DatumMode; label: string }[] = [
  { value: 'flat', label: '纯平面' },
  { value: 'gentle-ripple', label: '同步微澜' },
];

const DENSITY_LIST: readonly { value: DensityPreset; label: string }[] = [
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
];

const FPS_LIST: readonly { value: 30 | 60; label: string }[] = [
  { value: 60, label: '60 FPS' },
  { value: 30, label: '30 FPS' },
];

const INPUT_ICON_LIST: readonly { value: InputIconMode; label: string }[] = [
  { value: 'auto', label: '自动识别' },
  { value: 'xbox', label: 'Xbox' },
  { value: 'playstation', label: 'PlayStation' },
  { value: 'keyboard', label: '键鼠' },
];

const AUDIO_SOURCE_LIST: readonly { value: AudioInputSource; label: string }[] = [
  { value: 'local', label: '本地曲库' },
  { value: 'system', label: '系统音频捕获' },
  { value: 'process', label: '指定进程捕获' },
];

const LYRIC_STYLE_LIST: readonly { value: ExternalLyricStyle; label: string }[] = [
  { value: 'cinema-focus', label: '电影移焦' },
  { value: 'hud-horizon', label: '风挡平显' },
  { value: 'off', label: '关闭' },
];

const LENS_FLARE_LIST: readonly { value: LensFlareMode; label: string }[] = [
  { value: 'off', label: '关闭' },
  { value: 'subtle', label: '克制' },
  { value: 'cinematic', label: '电影级' },
];

const PRESET_DISPLAY_NAMES: Record<string, string> = {
  'AC8 Midnight Indigo': '午夜靛蓝',
  'Stratosphere Aurora': '平流层极光',
  'Solaris Low-Alt Wave': '低空炽浪',
};

const AC_QUICK_SWATCHES: readonly string[] = [
  '#02050d',
  '#050a18',
  '#0f2f72',
  '#1c5cff',
  '#5b3eff',
  '#00d9b8',
  '#00ff96',
  '#ff3b7f',
  '#ff8826',
  '#8fa4be',
];

interface HsvColor {
  h: number; // 0..360
  s: number; // 0..100
  v: number; // 0..100
}

function hexToHsv(hex: string): HsvColor {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255 || 0;
  const g = parseInt(clean.slice(2, 4), 16) / 255 || 0;
  const b = parseInt(clean.slice(4, 6), 16) / 255 || 0;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;

  let h = 0;
  if (d > 1e-6) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  const s = max <= 1e-6 ? 0 : (d / max) * 100;
  const v = max * 100;
  return { h: Math.round(h) % 360, s: Math.round(s), v: Math.round(v) };
}

function hsvToHex(h: number, s: number, v: number): string {
  const hh = ((h % 360) + 360) % 360;
  const ss = clamp(s, 0, 100) / 100;
  const vv = clamp(v, 0, 100) / 100;
  const c = vv * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vv - c;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hh < 60) [r1, g1, b1] = [c, x, 0];
  else if (hh < 120) [r1, g1, b1] = [x, c, 0];
  else if (hh < 180) [r1, g1, b1] = [0, c, x];
  else if (hh < 240) [r1, g1, b1] = [0, x, c];
  else if (hh < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];

  const toHex = (n: number): string =>
    Math.round(clamp((n + m) * 255, 0, 255))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r1)}${toHex(g1)}${toHex(b1)}`;
}

function getPresetDisplayName(name: string): string {
  return PRESET_DISPLAY_NAMES[name] ?? name;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function snapStep(value: number, step: number): number {
  return Math.round(value / step) * step;
}

function cycleIndex(current: number, len: number, dir: 1 | -1): number {
  return (current + dir + len) % len;
}

/**
 * Full-screen floating Ace Combat 7/8 monochrome console | OPTIONS | menu.
 * Strict 3-color palette (#F2F7FF / #8FA4BE / #071324), 6 English top tabs,
 * clean Chinese copy, full-width bottom description bar, zero scrollbar clutter.
 */
export class OptionsMenu {
  private readonly uiSound: UiSoundEngine;
  private readonly onNextShot?: () => void;
  private readonly onToggleFullscreen?: (fullscreen: boolean) => void;
  private readonly onRefreshAudioProcesses?: () => Promise<AudioProcessInfo[]>;
  private readonly onSelectLyricCandidate?: (candidateId: number) => void;
  private readonly onRefreshLyrics?: () => void;
  private readonly onCheckForUpdates?: () => Promise<UpdateCheckResult>;
  private readonly onOpenReleaseUrl?: (url: string) => Promise<boolean>;
  private readonly params: VisualTuningParams;
  private presetName: string;
  private isFullscreen = false;
  private audioProcesses: AudioProcessInfo[] = [];
  private lyricCandidates: LyricsCandidate[] = [];
  private selectedLyricCandidateId: number | null = null;
  private appVersion = '1.0.2';
  private updateStatus: 'idle' | 'checking' | 'up-to-date' | 'update-available' | 'error' = 'idle';
  private latestVersion: string | null = null;
  private releaseUrl: string | null = null;

  private readonly root: HTMLDivElement;
  private readonly tabButtons = new Map<TabId, HTMLButtonElement>();
  private readonly qHintEl: HTMLSpanElement;
  private readonly eHintEl: HTMLSpanElement;
  private readonly scrollUpEl: HTMLDivElement;
  private readonly scrollDownEl: HTMLDivElement;
  private readonly listEl: HTMLDivElement;
  private readonly descBarEl: HTMLDivElement;
  private readonly toastEl: HTMLDivElement;
  private readonly importInput: HTMLInputElement;
  private readonly footerEntries: {
    btn: HTMLButtonElement;
    dot: HTMLSpanElement | null;
    keySlot: HTMLSpanElement;
    glyph: GlyphId;
    keyboardText: string;
    gamepadOnly?: boolean;
  }[] = [];

  private readonly abortController = new AbortController();
  private changeListeners: ChangeListener[] = [];
  private visibilityListeners: VisibilityListener[] = [];

  private visible = false;
  private disposed = false;
  private activeTab: TabId = 'VISUALS';
  private selectedIndex = 0;
  private currentRows: RowDef[] = [];
  private interactiveIndices: number[] = [];
  private rowElements: HTMLDivElement[] = [];
  private rowRefreshers: (() => void)[] = [];
  private toastTimer: number | null = null;
  private lastWheelMs = 0;

  private sliderDrag: {
    hitEl: HTMLElement;
    min: number;
    max: number;
    step: number;
    apply: (v: number) => void;
  } | null = null;

  // Layered custom HSV color picker state (replaces native <input type="color">)
  private openColorKey: keyof ColorPalette | null = null;
  private openColorRowEl: HTMLDivElement | null = null;
  private colorHsv: HsvColor = { h: 210, s: 80, v: 50 };
  private colorSubRow = 0; // 0: H, 1: S, 2: V, 3: Quick Swatches
  private swatchIndex = 0;
  private hsvPanelEl: HTMLDivElement | null = null;
  private hsvSubRowEls: HTMLDivElement[] = [];
  private hsvSwatchEls: HTMLButtonElement[] = [];
  private hsvRefresh: (() => void) | null = null;

  constructor(parent: HTMLElement, uiSound: UiSoundEngine, options: OptionsMenuOptions = {}) {
    this.uiSound = uiSound;
    this.onNextShot = options.onNextShot;
    this.onToggleFullscreen = options.onToggleFullscreen;
    this.onRefreshAudioProcesses = options.onRefreshAudioProcesses;
    this.onSelectLyricCandidate = options.onSelectLyricCandidate;
    this.onRefreshLyrics = options.onRefreshLyrics;
    this.onCheckForUpdates = options.onCheckForUpdates;
    this.onOpenReleaseUrl = options.onOpenReleaseUrl;
    this.isFullscreen = Boolean(options.initialFullscreen);
    if (options.onChange) {
      this.changeListeners.push(options.onChange);
    }

    const stored = loadStoredTuning();
    this.presetName = stored.presetName;
    this.params = cloneParams(stored.params);

    this.root = document.createElement('div');
    this.root.className = 'sw-options';

    // Header
    const header = document.createElement('div');
    header.className = 'sw-opt-header';
    const title = document.createElement('h1');
    title.className = 'sw-opt-title';
    title.textContent = 'OPTIONS';
    header.appendChild(title);

    // Top English Tab Strip
    const tabsStrip = document.createElement('div');
    tabsStrip.className = 'sw-opt-tabs';
    this.qHintEl = document.createElement('span');
    this.qHintEl.className = 'sw-opt-tab-key';
    tabsStrip.appendChild(this.qHintEl);

    for (const tab of TABS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = tab === this.activeTab ? 'sw-opt-tab is-active' : 'sw-opt-tab';
      btn.textContent = tab;
      btn.addEventListener(
        'click',
        () => {
          this.switchTab(tab);
        },
        { signal: this.abortController.signal }
      );
      this.tabButtons.set(tab, btn);
      tabsStrip.appendChild(btn);
    }

    this.eHintEl = document.createElement('span');
    this.eHintEl.className = 'sw-opt-tab-key';
    tabsStrip.appendChild(this.eHintEl);

    // Main Parameter List Area (no hard-edged box, hidden scrollbar + micro overflow indicators)
    const body = document.createElement('div');
    body.className = 'sw-opt-body';
    const listFrame = document.createElement('div');
    listFrame.className = 'sw-opt-list-frame';

    this.scrollUpEl = document.createElement('div');
    this.scrollUpEl.className = 'sw-opt-scroll-ind';
    this.scrollUpEl.textContent = '▲';

    this.listEl = document.createElement('div');
    this.listEl.className = 'sw-opt-list';

    this.scrollDownEl = document.createElement('div');
    this.scrollDownEl.className = 'sw-opt-scroll-ind';
    this.scrollDownEl.textContent = '▼';

    listFrame.append(this.scrollUpEl, this.listEl, this.scrollDownEl);
    body.appendChild(listFrame);

    // Classic AC Full-Width Bottom Description Bar + Input Prompt Bar
    const bottom = document.createElement('div');
    bottom.className = 'sw-opt-bottom';

    this.descBarEl = document.createElement('div');
    this.descBarEl.className = 'sw-opt-desc-bar';

    const footer = document.createElement('div');
    footer.className = 'sw-opt-footer';
    const footerItems: readonly {
      key: string;
      glyph: GlyphId;
      label: string;
      gamepadOnly?: boolean;
      onClick?: () => void;
    }[] = [
      { key: '[↑/↓]', glyph: 'dpad-ud', label: '选择项目' },
      { key: '[←/→]', glyph: 'dpad-lr', label: '调节数值' },
      { key: '[Q/E]', glyph: 'lb-rb', label: '切换分页', onClick: () => this.stepTab(1) },
      {
        key: '[ENTER]',
        glyph: 'confirm',
        label: '确认',
        gamepadOnly: true,
        onClick: () => this.activateSelection(),
      },
      { key: '[R]', glyph: 'action-x', label: '重置当前页', onClick: () => this.resetCurrentTab() },
      { key: '[F2 / ESC]', glyph: 'cancel', label: '返回播放器', onClick: () => this.setVisible(false) },
    ];
    footerItems.forEach((item, idx) => {
      let dot: HTMLSpanElement | null = null;
      if (idx > 0) {
        dot = document.createElement('span');
        dot.className = 'sw-opt-foot-dot';
        dot.textContent = '·';
        footer.appendChild(dot);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sw-opt-foot-btn';
      const keySlot = document.createElement('span');
      keySlot.className = 'sw-opt-foot-key-slot';
      btn.append(keySlot, document.createTextNode(item.label));
      if (item.onClick) {
        btn.addEventListener('click', item.onClick, { signal: this.abortController.signal });
      }
      footer.appendChild(btn);
      this.footerEntries.push({
        btn,
        dot,
        keySlot,
        glyph: item.glyph,
        keyboardText: item.key,
        gamepadOnly: item.gamepadOnly,
      });
    });

    bottom.append(this.descBarEl, footer);

    // Monochrome Toast
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'sw-opt-toast';

    // Hidden JSON import input
    this.importInput = document.createElement('input');
    this.importInput.type = 'file';
    this.importInput.accept = '.json,application/json';
    this.importInput.style.display = 'none';
    this.importInput.addEventListener('change', this.handleImportFile, {
      signal: this.abortController.signal,
    });

    this.root.append(header, tabsStrip, body, bottom, this.toastEl);
    parent.append(this.root, this.importInput);

    this.setInputIconKind('keyboard');
    this.bindGlobalEvents();
    this.renderActiveTab();

    if (options.initialVisible) {
      this.setVisible(true);
    }
  }

  private buildRowsForTab(tab: TabId): RowDef[] {
    switch (tab) {
      case 'VISUALS':
        return [
          { kind: 'group', title: '点阵地形与前沿光丝' },
          {
            kind: 'slider',
            key: 'peakScale',
            label: '山峰高度倍率',
            desc: '调整上层波浪点阵的最大山脊起伏高度。',
            min: 5.0,
            max: 32.0,
            step: 0.5,
            decimals: 1,
          },
          {
            kind: 'slider',
            key: 'upperPointSize',
            label: '上层点阵粒径',
            desc: '调整上层点阵粒子的基础尺寸，并同步影响近景散景大小。',
            min: 0.9,
            max: 3.6,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'toggle',
            key: 'showSpectrumBars',
            label: '前沿频谱光丝',
            desc: '显示或隐藏波源前沿与点阵节点对齐的竖向发光细丝。',
          },
          {
            kind: 'slider',
            key: 'spectrumLineOpacity',
            label: '频谱光丝透明度',
            desc: '调整前沿频谱光丝的最大透明度，静音时仍会自动归零。',
            min: 0.0,
            max: 1.0,
            step: 0.02,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'spectrumLineGlow',
            label: '频谱光丝辉光',
            desc: '调整前沿频谱光丝顶端的自发光亮度。',
            min: 0.2,
            max: 2.4,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'lowerOpacity',
            label: '下层底板透明度',
            desc: '调整下层基准点阵的可见度。',
            min: 0.1,
            max: 0.5,
            step: 0.01,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'lowerWaveRatio',
            label: '下层跟随振幅',
            desc: '调整下层点阵随上层波浪同步起伏的比例。',
            min: 0.0,
            max: 0.4,
            step: 0.01,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'layerVerticalGap',
            label: '双层垂直间距',
            desc: '调整静息状态下双层点阵之间的初始间距。',
            min: 0.05,
            max: 4.0,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'selector',
            label: '下层基准模式',
            desc: '切换下层点阵为纯平面或随旋律轻柔呼吸。',
            resetKey: 'datumMode',
            getValue: () => this.params.datumMode,
            getDisplay: () =>
              DATUM_MODE_LIST.find((o) => o.value === this.params.datumMode)?.label ?? '同步微澜',
            cycle: (dir) => {
              const idx = DATUM_MODE_LIST.findIndex((o) => o.value === this.params.datumMode);
              this.params.datumMode =
                DATUM_MODE_LIST[cycleIndex(idx, DATUM_MODE_LIST.length, dir)].value;
            },
          },
          { kind: 'group', title: '大气与辉光' },
          {
            kind: 'toggle',
            key: 'showSandboxFrame',
            label: '经纬参考线',
            desc: '显示或隐藏多层静态经纬参考线。',
          },
          {
            kind: 'slider',
            key: 'gridOpacity',
            label: '经纬线透明度',
            desc: '调整静态经纬参考线的整体透明度。',
            min: 0.0,
            max: 1.5,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'auroraIntensity',
            label: '远景极光强度',
            desc: '调整地平线弧形极光光幕的亮度。',
            min: 0.0,
            max: 1.5,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'windStreaksIntensity',
            label: '气流丝线强度',
            desc: '调整高空破风气流细线的亮度。',
            min: 0.0,
            max: 1.5,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'fogDensity',
            label: '大气雾浓度',
            desc: '调整远景深蓝大气雾的消融速度。',
            min: 0.001,
            max: 0.009,
            step: 0.0002,
            decimals: 4,
          },
          {
            kind: 'slider',
            key: 'bloomStrength',
            label: '辉光强度',
            desc: '调整高亮峰顶与前沿光丝的柔和泛光强度。',
            min: 0.0,
            max: 1.6,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'bloomThreshold',
            label: '辉光阈值',
            desc: '调整开始触发柔和泛光的亮度门槛。',
            min: 0.35,
            max: 1.0,
            step: 0.02,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'vignetteStrength',
            label: '四角暗角强度',
            desc: '调整屏幕边缘的柔和压暗程度。',
            min: 0.0,
            max: 0.7,
            step: 0.02,
            decimals: 2,
          },
          {
            kind: 'selector',
            label: '镜头炫光',
            desc: '变形宽银幕水平拉丝与镀膜色散鬼影（关闭时零渲染开销）。',
            resetKey: 'lensFlareMode',
            getValue: () => this.params.lensFlareMode,
            getDisplay: () =>
              LENS_FLARE_LIST.find((o) => o.value === this.params.lensFlareMode)?.label ?? '克制',
            cycle: (dir) => {
              const idx = LENS_FLARE_LIST.findIndex(
                (o) => o.value === this.params.lensFlareMode
              );
              this.params.lensFlareMode =
                LENS_FLARE_LIST[cycleIndex(idx, LENS_FLARE_LIST.length, dir)].value;
            },
          },
          {
            kind: 'slider',
            key: 'choirSkyBreath',
            label: '高音天幕呼吸',
            desc: '人声与高音弦乐对远景极光拉升及辉光呼吸的驱动幅度，设为 0 关闭。',
            min: 0.0,
            max: 2.0,
            step: 0.05,
            decimals: 2,
          },
        ];

      case 'COLOR':
        return [
          { kind: 'group', title: '动态色彩联动' },
          {
            kind: 'slider',
            key: 'rgbSaturation',
            label: '色彩饱和度',
            desc: '调整点阵与前沿光丝的整体色彩饱和度。',
            min: 0.2,
            max: 2.0,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'poolIntensity',
            label: '游走光域强度',
            desc: '调整随音乐呼吸扩张的彩色光域亮度。',
            min: 0.0,
            max: 2.2,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'waveColorPulse',
            label: '滚动色浪强度',
            desc: '调整随波浪逐排推进的彩色色带强度。',
            min: 0.0,
            max: 2.2,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'musicColorReact',
            label: '音乐染色响应',
            desc: '调整音乐能量对色彩变化的整体驱动灵敏度。',
            min: 0.0,
            max: 2.0,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'beatFlashGain',
            label: '鼓点闪色增益',
            desc: '调整鼓点与强音触发色彩提亮的幅度。',
            min: 0.0,
            max: 2.5,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'valleyDimming',
            label: '波谷压暗度',
            desc: '压暗静息波谷区域，拉开暗谷与亮峰的明暗反差。',
            min: 0.0,
            max: 1.0,
            step: 0.02,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'colorFlowSpeed',
            label: '色带流动速度',
            desc: '调整光谱色带与彩色光域的漂移速度。',
            min: 0.0,
            max: 2.5,
            step: 0.05,
            decimals: 2,
          },
          { kind: 'group', title: '基础色板' },
          {
            kind: 'color',
            paletteKey: 'skyZenith',
            label: '天顶夜空色',
            desc: '调整天顶深海夜空的基准色。',
          },
          {
            kind: 'color',
            paletteKey: 'skyHorizon',
            label: '地平线夜色',
            desc: '调整地平线附近的暗夜过渡色。',
          },
          {
            kind: 'color',
            paletteKey: 'valleyColor',
            label: '低谷辅色调',
            desc: '调整极光与氛围低谷区域的参考色。',
          },
          {
            kind: 'color',
            paletteKey: 'slopeColor',
            label: '山腰辅色调',
            desc: '调整山腰与辅助线条的参考色。',
          },
          {
            kind: 'color',
            paletteKey: 'peakColor',
            label: '峰顶高光色',
            desc: '调整极光高光峰顶区域的参考色。',
          },
          {
            kind: 'color',
            paletteKey: 'datumColor',
            label: '底板基准色',
            desc: '调整下层点阵与主经纬线的参考色。',
          },
        ];

      case 'AUDIO':
        return [
          { kind: 'group', title: '频谱动态响应' },
          {
            kind: 'slider',
            key: 'waveScrollSpeed',
            label: '波浪滚动速度',
            desc: '调整波浪从前沿波源排向后推进的速度。',
            min: 6,
            max: 60,
            step: 1,
            decimals: 0,
          },
          {
            kind: 'slider',
            key: 'spectrumSensitivity',
            label: '频谱输入增益',
            desc: '调整音频频谱驱动山峰起伏的整体灵敏度。',
            min: 0.3,
            max: 3.0,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'noiseFloor',
            label: '底噪扣除阈值',
            desc: '提高后弱音与间隙能更干净地落回基准面。',
            min: 0.0,
            max: 0.55,
            step: 0.01,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'contrastGamma',
            label: '波峰反差幂次',
            desc: '提高后主旋律波峰会更加鲜明立体。',
            min: 1.0,
            max: 3.5,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'transientFlux',
            label: '瞬态律动强度',
            desc: '增强强音冲击带来的实时起伏，避免高潮段变平。',
            min: 0.0,
            max: 2.5,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'localContrast',
            label: '局部峰谷反差',
            desc: '增强相邻频段的起伏对比，凸显多乐器层次。',
            min: 0.0,
            max: 2.5,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'ridgeSmoothness',
            label: '山脊平滑度',
            desc: '在锐利山脊与柔顺起伏轮廓之间取得平衡。',
            min: 0.0,
            max: 2.5,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'spectrumReleaseDamping',
            label: '波峰缓释阻尼',
            desc: '数值越高，音乐波峰回落的余韵越舒缓。',
            min: 0.6,
            max: 0.98,
            step: 0.01,
            decimals: 2,
          },
          { kind: 'group', title: '外接音频联动' },
          {
            kind: 'slider',
            key: 'externalLatencyMs',
            label: '外接延迟补偿',
            desc: '仅在外接捕获模式下生效，用于对齐蓝牙耳机音频延迟。',
            min: 0,
            max: 300,
            step: 10,
            decimals: 0,
            unit: ' ms',
          },
          {
            kind: 'slider',
            key: 'externalInputGain',
            label: '外接输入增益',
            desc: '仅在外接捕获模式下生效，在自动响度补偿之上微调频谱与氛围响应猛度。',
            min: 0.5,
            max: 2.0,
            step: 0.05,
            decimals: 2,
            unit: 'x',
          },
        ];

      case 'CAMERA':
        return [
          { kind: 'group', title: '导演运镜' },
          {
            kind: 'selector',
            label: '相机模式',
            desc: '选择自动巡航切镜，或锁定单一运镜轨迹。',
            resetKey: 'cameraMode',
            getValue: () => this.params.cameraMode,
            getDisplay: () =>
              CAMERA_MODE_LIST.find((o) => o.value === this.params.cameraMode)?.label ?? '自动巡航',
            cycle: (dir) => {
              const idx = CAMERA_MODE_LIST.findIndex((o) => o.value === this.params.cameraMode);
              this.params.cameraMode =
                CAMERA_MODE_LIST[cycleIndex(idx, CAMERA_MODE_LIST.length, dir)].value;
            },
          },
          {
            kind: 'selector',
            label: '切镜方式',
            desc: '选择直接切入运动机位或平滑过渡衔接。',
            resetKey: 'camSwitchStyle',
            getValue: () => this.params.camSwitchStyle,
            getDisplay: () =>
              CAM_SWITCH_LIST.find((o) => o.value === this.params.camSwitchStyle)?.label ?? '硬切',
            cycle: (dir) => {
              const idx = CAM_SWITCH_LIST.findIndex((o) => o.value === this.params.camSwitchStyle);
              this.params.camSwitchStyle =
                CAM_SWITCH_LIST[cycleIndex(idx, CAM_SWITCH_LIST.length, dir)].value;
            },
          },
          {
            kind: 'slider',
            key: 'camSwitchInterval',
            label: '镜头停留时长',
            desc: '自动巡航模式下单个镜头的停留秒数。',
            min: 5,
            max: 30,
            step: 1,
            decimals: 0,
            unit: 's',
          },
          {
            kind: 'action',
            label: '切换下一机位',
            desc: '立即切入下一组运镜视角。',
            tag: '执行',
            run: () => {
              this.onNextShot?.();
              this.showToast('已切换镜位');
            },
          },
          { kind: 'group', title: '飞行手感' },
          {
            kind: 'slider',
            key: 'flightSpeed',
            label: '巡航速度',
            desc: '调整相机沿着轨迹推进的整体速度。',
            min: 0.3,
            max: 2.5,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'maxRollDeg',
            label: '最大压坡度',
            desc: '调整转向时允许的最大侧倾角度。',
            min: 0,
            max: 30,
            step: 0.5,
            decimals: 1,
            unit: '°',
          },
          {
            kind: 'slider',
            key: 'cameraSmoothness',
            label: '阻尼柔和度',
            desc: '数值越高，镜头转向与跟随越沉稳顺滑。',
            min: 0.3,
            max: 2.5,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'airDrift',
            label: '气流呼吸微动',
            desc: '调整平飞时轻微的自然起伏晃动幅度。',
            min: 0.0,
            max: 2.0,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'dynamicFovStrength',
            label: '动态广角强度',
            desc: '高潮段落随音乐能量自动拉宽视野的幅度。',
            min: 0.0,
            max: 2.0,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'kickCameraImpact',
            label: '重击加力冲击',
            desc: '强鼓点触发的丝滑机身低频共振与加力推背视野微张强度，设为 0 关闭。',
            min: 0.0,
            max: 2.0,
            step: 0.05,
            decimals: 2,
          },
          {
            kind: 'slider',
            key: 'sourceDistance',
            label: '波源视距',
            desc: '调整相机与前沿波源排之间的观察距离。',
            min: 55,
            max: 200,
            step: 2,
            decimals: 0,
          },
          {
            kind: 'slider',
            key: 'cameraMinClearance',
            label: '最低净空高度',
            desc: '防止低空掠过时镜头穿入高耸波峰。',
            min: 3.0,
            max: 18.0,
            step: 0.5,
            decimals: 1,
          },
        ];

      case 'PRESETS': {
        const presetRows: RowDef[] = ATMOSPHERE_PRESETS.map((preset) => {
          const display = getPresetDisplayName(preset.name);
          return {
            kind: 'action',
            label: display,
            desc: `应用内置视觉氛围预设「${display}」。`,
            tag: this.presetName === preset.name ? '当前' : '应用',
            run: () => {
              this.presetName = preset.name;
              applyVisualPresetParams(this.params, preset.params);
              this.emitChange();
              this.renderActiveTab();
              this.showToast(`已应用预设：${display}`);
            },
          };
        });

        return [
          { kind: 'group', title: '内置视觉预设' },
          ...presetRows,
          { kind: 'group', title: '配置管理' },
          {
            kind: 'action',
            label: '保存为默认配置',
            desc: '将当前参数保存至本地，下次启动时自动生效。',
            tag: '保存',
            run: () => {
              saveStoredTuning(this.presetName, this.params);
              this.showToast('已保存为默认配置');
            },
          },
          {
            kind: 'action',
            label: '导出配置',
            desc: '将当前参数导出为本地文件以便备份或分享。',
            tag: '导出',
            run: () => {
              this.exportJsonFile();
            },
          },
          {
            kind: 'action',
            label: '导入配置',
            desc: '从本地配置文件读取并实时应用全部参数。',
            tag: '导入',
            run: () => {
              this.importInput.click();
            },
          },
          {
            kind: 'action',
            label: '恢复出厂默认',
            desc: '清除已保存的自定义调整并恢复当前预设初始值（保留音频输入源）。',
            tag: '重置',
            danger: true,
            run: () => {
              const prevSource = this.params.audioInputSource;
              const prevProc = this.params.externalProcessName;
              const restored = resetStoredTuning(this.presetName);
              Object.assign(this.params, restored);
              this.params.audioInputSource = prevSource;
              this.params.externalProcessName = prevProc;
              this.emitChange();
              this.renderActiveTab();
              this.showToast('已恢复出厂默认（已保留音频输入源）');
            },
          },
        ];
      }

      case 'SYSTEM':
        return [
          { kind: 'group', title: '性能' },
          {
            kind: 'selector',
            label: '帧率上限',
            desc: '选择 60 FPS 流畅渲染或 30 FPS 节能运行。',
            resetKey: 'fpsCap',
            getValue: () => String(this.params.fpsCap),
            getDisplay: () =>
              FPS_LIST.find((o) => o.value === this.params.fpsCap)?.label ?? '60 FPS',
            cycle: (dir) => {
              const idx = FPS_LIST.findIndex((o) => o.value === this.params.fpsCap);
              this.params.fpsCap = FPS_LIST[cycleIndex(idx, FPS_LIST.length, dir)].value;
            },
          },
          {
            kind: 'selector',
            label: '点阵密度',
            desc: '调整点阵精细度，低档位可显著降低显卡负载。',
            resetKey: 'density',
            getValue: () => this.params.density,
            getDisplay: () =>
              DENSITY_LIST.find((o) => o.value === this.params.density)?.label ?? '中',
            cycle: (dir) => {
              const idx = DENSITY_LIST.findIndex((o) => o.value === this.params.density);
              this.params.density = DENSITY_LIST[cycleIndex(idx, DENSITY_LIST.length, dir)].value;
            },
          },
          { kind: 'group', title: '界面与输入' },
          {
            kind: 'selector',
            label: '显示模式',
            desc: '切换窗口模式或真全屏模式（亦可按 F11 / Alt+Enter 切换）。',
            getValue: () => (this.isFullscreen ? 'fullscreen' : 'windowed'),
            getDisplay: () => (this.isFullscreen ? '全屏' : '窗口'),
            cycle: () => {
              const next = !this.isFullscreen;
              this.isFullscreen = next;
              this.onToggleFullscreen?.(next);
            },
          },
          {
            kind: 'toggle',
            key: 'uiSoundEnabled',
            label: '界面音效',
            desc: '开启或关闭菜单操作时的轻柔提示音。',
          },
          {
            kind: 'toggle',
            key: 'autoHideHud',
            label: '界面自动淡出',
            desc: '鼠标静置 5 秒后自动隐藏播放界面。',
          },
          {
            kind: 'selector',
            label: '按键图标风格',
            desc: '自动识别或手动指定界面中的键鼠与手柄图标样式。',
            resetKey: 'inputIconMode',
            getValue: () => this.params.inputIconMode,
            getDisplay: () =>
              INPUT_ICON_LIST.find((o) => o.value === this.params.inputIconMode)?.label ??
              '自动识别',
            cycle: (dir) => {
              const idx = INPUT_ICON_LIST.findIndex((o) => o.value === this.params.inputIconMode);
              this.params.inputIconMode =
                INPUT_ICON_LIST[cycleIndex(idx, INPUT_ICON_LIST.length, dir)].value;
            },
          },
          ...(isTauriRuntime()
            ? ([
                {
                  kind: 'selector',
                  label: '音频输入源',
                  desc: '在本地曲库播放、系统回环捕获与指定进程捕获之间切换。',
                  resetKey: 'audioInputSource',
                  getValue: () => this.params.audioInputSource,
                  getDisplay: () =>
                    AUDIO_SOURCE_LIST.find((o) => o.value === this.params.audioInputSource)
                      ?.label ?? '本地曲库',
                  cycle: (dir) => {
                    const idx = AUDIO_SOURCE_LIST.findIndex(
                      (o) => o.value === this.params.audioInputSource
                    );
                    this.params.audioInputSource =
                      AUDIO_SOURCE_LIST[cycleIndex(idx, AUDIO_SOURCE_LIST.length, dir)].value;
                    if (
                      this.params.audioInputSource === 'process' &&
                      this.audioProcesses.length === 0 &&
                      this.onRefreshAudioProcesses
                    ) {
                      void this.onRefreshAudioProcesses().then((list) => {
                        this.setAudioProcesses(list);
                      });
                    }
                    window.setTimeout(() => {
                      if (!this.disposed && this.visible && this.activeTab === 'SYSTEM') {
                        this.renderActiveTab();
                      }
                    }, 0);
                  },
                },
                ...(this.params.audioInputSource === 'process'
                  ? ([
                      {
                        kind: 'selector',
                        label: '目标音频进程',
                        desc: '选择要隔离捕获的播放器进程，自动优先识别网易云音乐。',
                        getValue: () => this.params.externalProcessName,
                        getDisplay: () => {
                          if (this.audioProcesses.length === 0) {
                            return this.params.externalProcessName
                              ? this.params.externalProcessName
                              : '未检测到进程';
                          }
                          const matched = this.audioProcesses.find(
                            (p) =>
                              p.name.toLowerCase() ===
                              this.params.externalProcessName.toLowerCase()
                          );
                          const chosen = matched ?? this.audioProcesses[0];
                          return chosen.isActive ? `${chosen.displayName} (发声)` : chosen.displayName;
                        },
                        cycle: (dir) => {
                          if (this.audioProcesses.length === 0) return;
                          const curIdx = this.audioProcesses.findIndex(
                            (p) =>
                              p.name.toLowerCase() ===
                              this.params.externalProcessName.toLowerCase()
                          );
                          const next =
                            this.audioProcesses[
                              cycleIndex(curIdx < 0 ? 0 : curIdx, this.audioProcesses.length, dir)
                            ];
                          this.params.externalProcessName = next.name;
                        },
                      },
                      {
                        kind: 'action',
                        label: '刷新音频进程',
                        desc: '重新扫描当前运行及正在发声的音频进程。',
                        tag: '刷新',
                        run: () => {
                          if (!this.onRefreshAudioProcesses) return;
                          void this.onRefreshAudioProcesses().then((list) => {
                            this.setAudioProcesses(list);
                            this.showToast(
                              list.length > 0 ? `已识别 ${list.length} 个进程` : '未检测到音频进程'
                            );
                          });
                        },
                      },
                    ] as RowDef[])
                  : []),
              ] as RowDef[])
            : ([
                {
                  kind: 'readonly',
                  label: '音频输入源',
                  desc: '浏览器调试模式仅支持本地曲库，桌面端可使用系统或进程音频捕获。',
                  value: '本地曲库',
                },
              ] as RowDef[])),
          { kind: 'group', title: '外接歌词' },
          {
            kind: 'selector',
            label: '外接歌词样式',
            desc: '电影移焦（镜头光学景深与双层记忆残影）、风挡平显（顶部水平固定）或关闭。',
            resetKey: 'externalLyricStyle',
            getValue: () => this.params.externalLyricStyle,
            getDisplay: () =>
              LYRIC_STYLE_LIST.find((o) => o.value === this.params.externalLyricStyle)?.label ??
              '电影移焦',
            cycle: (dir) => {
              const idx = LYRIC_STYLE_LIST.findIndex(
                (o) => o.value === this.params.externalLyricStyle
              );
              this.params.externalLyricStyle =
                LYRIC_STYLE_LIST[cycleIndex(idx, LYRIC_STYLE_LIST.length, dir)].value;
            },
          },
          ...(this.params.audioInputSource !== 'local' && this.lyricCandidates.length > 0
            ? ([
                {
                  kind: 'selector',
                  label: '歌词匹配版本',
                  desc: '若自动匹配到短版/翻唱词，可左右切换候选专辑版本并自动更新缓存。',
                  getValue: () => String(this.selectedLyricCandidateId ?? ''),
                  getDisplay: () => {
                    const list = this.lyricCandidates;
                    let idx = list.findIndex((c) => c.id === this.selectedLyricCandidateId);
                    if (idx < 0) idx = 0;
                    const c = list[idx];
                    const rawName = (c.album || c.title || '未知版本').trim();
                    const shortName =
                      rawName.length > 16 ? `${rawName.slice(0, 15)}…` : rawName;
                    const totalSec = Math.floor(Math.max(0, c.durationMs) / 1000);
                    const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
                    const ss = String(totalSec % 60).padStart(2, '0');
                    const durStr = totalSec > 0 ? ` (${mm}:${ss})` : '';
                    return `${idx + 1}/${list.length} ${shortName}${durStr}`;
                  },
                  cycle: (dir) => {
                    const list = this.lyricCandidates;
                    if (list.length === 0) return;
                    let idx = list.findIndex((c) => c.id === this.selectedLyricCandidateId);
                    if (idx < 0) idx = 0;
                    const next = list[cycleIndex(idx, list.length, dir)];
                    this.selectedLyricCandidateId = next.id;
                    this.onSelectLyricCandidate?.(next.id);
                  },
                },
              ] as RowDef[])
            : []),
          ...(this.params.audioInputSource !== 'local' && this.onRefreshLyrics
            ? ([
                {
                  kind: 'action',
                  label: '重新匹配歌词',
                  desc: '绕过本地缓存重新联网检索当前歌曲的歌词、封面与完整合作歌手信息。',
                  tag: 'REFRESH',
                  run: () => {
                    this.onRefreshLyrics?.();
                    this.showToast('正在重新匹配歌词');
                  },
                },
              ] as RowDef[])
            : []),
          {
            kind: 'toggle',
            key: 'lyricShowTranslation',
            label: '歌词双语译文',
            desc: '开启后在原文下方显示柔和淡银灰译文（若曲目提供翻译）。',
          },
          {
            kind: 'slider',
            key: 'lyricOffsetMs',
            label: '歌词时间偏移',
            desc: '微调外接播放或蓝牙耳机延迟下的同步歌词踩点（正值提前）。',
            min: -2000,
            max: 2000,
            step: 100,
            decimals: 0,
            unit: ' ms',
          },
          { kind: 'group', title: '版本与更新' },
          {
            kind: 'action',
            label: '检查更新',
            desc: '仅在手动触发时联网检测 GitHub Releases，启动零后台请求。',
            tag: `检查更新  v${this.appVersion}`,
            compactTag: true,
            getTag: () => {
              switch (this.updateStatus) {
                case 'checking':
                  return '检测中...';
                case 'up-to-date':
                  return `已是最新版本 (v${this.appVersion})`;
                case 'update-available':
                  return `发现新版本 v${this.latestVersion} · 点击前往下载`;
                case 'error':
                  return '检测失败，请检查网络或重试';
                default:
                  return `检查更新  v${this.appVersion}`;
              }
            },
            getDesc: () => {
              switch (this.updateStatus) {
                case 'checking':
                  return '正在向 GitHub Releases 发送轻量重定向检测...';
                case 'up-to-date':
                  return `当前版本 v${this.appVersion} 已是最新正式版本，再次确认可重新检测。`;
                case 'update-available':
                  return `检测到新版本 v${this.latestVersion}，按确认键或点击唤起浏览器前往下载页面。`;
                case 'error':
                  return '未能连接更新服务器（可能离线或超时），不影响本地播放，按确认键可重试。';
                default:
                  return `当前版本 v${this.appVersion}；仅在手动触发时检测 GitHub Releases，零后台请求。`;
              }
            },
            run: () => this.triggerUpdateAction(),
          },
        ];
    }
  }

  private renderActiveTab(): void {
    this.tabButtons.forEach((btn, tab) => {
      btn.classList.toggle('is-active', tab === this.activeTab);
    });

    this.closeColorPicker(false);
    this.currentRows = this.buildRowsForTab(this.activeTab);
    this.interactiveIndices = [];
    this.rowElements = [];
    this.rowRefreshers = [];
    this.listEl.textContent = '';

    this.currentRows.forEach((row, idx) => {
      if (row.kind === 'group') {
        const heading = document.createElement('div');
        heading.className = 'sw-opt-group';
        heading.textContent = row.title;
        this.listEl.appendChild(heading);
        return;
      }

      const rowEl = document.createElement('div');
      rowEl.className = row.kind === 'readonly' ? 'sw-opt-row is-readonly' : 'sw-opt-row';
      const labelEl = document.createElement('span');
      labelEl.className = 'sw-opt-label';
      labelEl.textContent = row.label;
      const ctrlEl = document.createElement('div');
      ctrlEl.className = 'sw-opt-control';

      rowEl.append(labelEl, ctrlEl);

      const listPos = this.rowElements.length;
      this.rowElements.push(rowEl);
      this.interactiveIndices.push(idx);

      let refresh = (): void => {};

      if (row.kind === 'slider') {
        const decBtn = document.createElement('button');
        decBtn.type = 'button';
        decBtn.className = 'sw-ac-step-btn';
        decBtn.textContent = '◀';
        decBtn.setAttribute('aria-label', `减少 ${row.label}`);

        const hit = document.createElement('div');
        hit.className = 'sw-ac-slider-hit';
        const track = document.createElement('div');
        track.className = 'sw-ac-slider-track';
        const fill = document.createElement('div');
        fill.className = 'sw-ac-slider-fill';
        track.appendChild(fill);
        hit.appendChild(track);

        const valEl = document.createElement('span');
        valEl.className = 'sw-ac-slider-val';

        const incBtn = document.createElement('button');
        incBtn.type = 'button';
        incBtn.className = 'sw-ac-step-btn';
        incBtn.textContent = '▶';
        incBtn.setAttribute('aria-label', `增加 ${row.label}`);

        const decimals = row.decimals ?? (row.step < 0.01 ? 4 : row.step < 0.1 ? 2 : 1);
        const applyVal = (nextRaw: number): void => {
          const clamped = clamp(snapStep(nextRaw, row.step), row.min, row.max);
          const fixed = Number(clamped.toFixed(Math.max(decimals, 4)));
          this.params[row.key] = fixed as never;
          refresh();
          this.emitChange();
          this.uiSound.playAdjust();
        };

        refresh = (): void => {
          const cur = Number(this.params[row.key]);
          const pct = clamp((cur - row.min) / Math.max(1e-6, row.max - row.min), 0, 1);
          fill.style.width = `${(pct * 100).toFixed(2)}%`;
          valEl.textContent = `${cur.toFixed(decimals)}${row.unit ?? ''}`;
        };

        decBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.selectListPosition(listPos, false);
          applyVal(Number(this.params[row.key]) - row.step);
        });
        incBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.selectListPosition(listPos, false);
          applyVal(Number(this.params[row.key]) + row.step);
        });
        hit.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
          this.selectListPosition(listPos, false);
          this.sliderDrag = {
            hitEl: hit,
            min: row.min,
            max: row.max,
            step: row.step,
            apply: applyVal,
          };
          this.updateDraggedSlider(e.clientX);
        });

        ctrlEl.append(decBtn, hit, valEl, incBtn);
        refresh();
      } else if (row.kind === 'toggle') {
        const leftBtn = document.createElement('button');
        leftBtn.type = 'button';
        leftBtn.className = 'sw-ac-step-btn';
        leftBtn.textContent = '‹';
        const valEl = document.createElement('span');
        valEl.className = 'sw-ac-sel-val';
        const rightBtn = document.createElement('button');
        rightBtn.type = 'button';
        rightBtn.className = 'sw-ac-step-btn';
        rightBtn.textContent = '›';

        refresh = (): void => {
          const on = Boolean(this.params[row.key]);
          valEl.textContent = on ? (row.onLabel ?? '开启') : (row.offLabel ?? '关闭');
        };

        const toggleIt = (): void => {
          this.params[row.key] = !this.params[row.key] as never;
          refresh();
          this.emitChange();
          this.uiSound.playAdjust();
        };

        leftBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.selectListPosition(listPos, false);
          toggleIt();
        });
        rightBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.selectListPosition(listPos, false);
          toggleIt();
        });
        rowEl.addEventListener('click', () => {
          this.selectListPosition(listPos, false);
          toggleIt();
        });

        ctrlEl.append(leftBtn, valEl, rightBtn);
        refresh();
      } else if (row.kind === 'selector') {
        const leftBtn = document.createElement('button');
        leftBtn.type = 'button';
        leftBtn.className = 'sw-ac-step-btn';
        leftBtn.textContent = '‹';
        const valEl = document.createElement('span');
        valEl.className = 'sw-ac-sel-val';
        const rightBtn = document.createElement('button');
        rightBtn.type = 'button';
        rightBtn.className = 'sw-ac-step-btn';
        rightBtn.textContent = '›';

        refresh = (): void => {
          valEl.textContent = row.getDisplay();
        };

        const step = (dir: 1 | -1): void => {
          row.cycle(dir);
          refresh();
          this.emitChange();
          this.uiSound.playAdjust();
        };

        leftBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.selectListPosition(listPos, false);
          step(-1);
        });
        rightBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.selectListPosition(listPos, false);
          step(1);
        });
        rowEl.addEventListener('click', () => {
          this.selectListPosition(listPos, false);
          step(1);
        });

        ctrlEl.append(leftBtn, valEl, rightBtn);
        refresh();
      } else if (row.kind === 'color') {
        const wrap = document.createElement('div');
        wrap.className = 'sw-ac-color-wrap';
        const swatch = document.createElement('span');
        swatch.className = 'sw-ac-color-swatch';
        const hexEl = document.createElement('span');
        hexEl.className = 'sw-ac-color-hex';

        refresh = (): void => {
          const hex = this.params.palette[row.paletteKey].toUpperCase();
          swatch.style.backgroundColor = hex;
          hexEl.textContent = hex;
        };

        rowEl.addEventListener('click', () => {
          this.selectListPosition(listPos, false);
          if (this.openColorKey === row.paletteKey) {
            this.uiSound.playBack();
            this.closeColorPicker(true);
          } else {
            this.uiSound.playConfirm();
            this.openColorPicker(row.paletteKey, rowEl, listPos);
          }
        });

        wrap.append(swatch, hexEl);
        ctrlEl.appendChild(wrap);
        refresh();
      } else if (row.kind === 'action') {
        const tagEl = document.createElement('span');
        tagEl.className = [
          'sw-ac-action-tag',
          row.danger ? 'is-danger' : '',
          row.compactTag ? 'is-status' : '',
        ]
          .filter(Boolean)
          .join(' ');
        refresh = () => {
          tagEl.textContent = row.getTag ? row.getTag() : row.tag;
        };
        refresh();
        ctrlEl.appendChild(tagEl);

        rowEl.addEventListener('click', () => {
          this.selectListPosition(listPos, false);
          this.uiSound.playConfirm();
          row.run();
        });
      } else if (row.kind === 'readonly') {
        const valEl = document.createElement('span');
        valEl.className = 'sw-ac-sel-val is-dim';
        valEl.textContent = row.value;
        ctrlEl.appendChild(valEl);
      }

      rowEl.addEventListener('pointerenter', () => {
        if (this.openColorKey !== null) return;
        if (performance.now() - this.lastWheelMs < 140) return;
        if (this.selectedIndex !== listPos) {
          this.selectListPosition(listPos, true, false);
        }
      });

      this.rowRefreshers.push(refresh);
      this.listEl.appendChild(rowEl);
    });

    this.listEl.scrollTop = 0;
    this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, this.rowElements.length - 1));
    this.updateSelectionVisuals(false);
    this.updateScrollIndicators();
  }

  private updateScrollIndicators(): void {
    const el = this.listEl;
    const canUp = el.scrollTop > 2;
    const canDown = el.scrollTop + el.clientHeight < el.scrollHeight - 2;
    this.scrollUpEl.classList.toggle('is-visible', canUp);
    this.scrollDownEl.classList.toggle('is-visible', canDown);
    el.classList.toggle('has-both-fade', canUp && canDown);
    el.classList.toggle('has-top-fade', canUp && !canDown);
    el.classList.toggle('has-bottom-fade', !canUp && canDown);
  }

  private selectListPosition(listPos: number, playSound: boolean, scrollIntoView = false): void {
    if (this.rowElements.length === 0) return;
    const clamped = clamp(listPos, 0, this.rowElements.length - 1);
    if (clamped === this.selectedIndex) return;
    this.selectedIndex = clamped;
    this.updateSelectionVisuals(scrollIntoView);
    if (playSound) {
      this.uiSound.playHover();
    }
  }

  private updateSelectionVisuals(scrollIntoView: boolean): void {
    this.rowElements.forEach((el, idx) => {
      el.classList.toggle('is-selected', idx === this.selectedIndex);
    });
    const rowIdx = this.interactiveIndices[this.selectedIndex];
    const row = rowIdx !== undefined ? this.currentRows[rowIdx] : undefined;
    if (row && row.kind !== 'group') {
      this.descBarEl.textContent =
        row.kind === 'action' && row.getDesc ? row.getDesc() : row.desc;
    } else {
      this.descBarEl.textContent = '';
    }
    if (scrollIntoView) {
      const target = this.rowElements[this.selectedIndex];
      target?.scrollIntoView({ block: 'nearest' });
      this.updateScrollIndicators();
    }
  }

  private openColorPicker(
    paletteKey: keyof ColorPalette,
    rowEl: HTMLDivElement,
    listPos: number
  ): void {
    this.closeColorPicker(false);

    this.openColorKey = paletteKey;
    this.openColorRowEl = rowEl;
    rowEl.classList.add('is-color-open');
    this.colorHsv = hexToHsv(this.params.palette[paletteKey]);
    this.colorSubRow = 0;

    const curHexLower = this.params.palette[paletteKey].toLowerCase();
    const matchedSwatch = AC_QUICK_SWATCHES.findIndex((s) => s.toLowerCase() === curHexLower);
    this.swatchIndex = matchedSwatch >= 0 ? matchedSwatch : 0;

    const panel = document.createElement('div');
    panel.className = 'sw-hsv-panel';
    panel.addEventListener('click', (e) => e.stopPropagation());

    // Header preview
    const head = document.createElement('div');
    head.className = 'sw-hsv-head';
    const previewGroup = document.createElement('div');
    previewGroup.className = 'sw-hsv-preview-group';
    const previewBox = document.createElement('span');
    previewBox.className = 'sw-hsv-preview';
    const hexReadout = document.createElement('span');
    hexReadout.className = 'sw-hsv-hex';
    previewGroup.append(previewBox, hexReadout);
    const backHint = document.createElement('span');
    backHint.className = 'sw-hsv-back-hint';
    backHint.textContent = 'ESC / B 返回列表';
    head.append(previewGroup, backHint);
    panel.appendChild(head);

    this.hsvSubRowEls = [];
    this.hsvSwatchEls = [];

    const applyHsvLive = (): void => {
      const hex = hsvToHex(this.colorHsv.h, this.colorHsv.s, this.colorHsv.v);
      this.params.palette[paletteKey] = hex;
      this.rowRefreshers[listPos]?.();
      refreshHsvUi();
      this.emitChange();
    };

    const channelRefs: {
      fillOrMarker: HTMLDivElement;
      valEl: HTMLSpanElement;
    }[] = [];

    const channels: readonly {
      label: string;
      isHue: boolean;
      min: number;
      max: number;
      step: number;
      get: () => number;
      set: (v: number) => void;
      fmt: (v: number) => string;
    }[] = [
      {
        label: '色相 H',
        isHue: true,
        min: 0,
        max: 360,
        step: 1,
        get: () => this.colorHsv.h,
        set: (v) => {
          this.colorHsv.h = Math.round(clamp(v, 0, 360)) % 360;
        },
        fmt: (v) => `${Math.round(v)}°`,
      },
      {
        label: '饱和度 S',
        isHue: false,
        min: 0,
        max: 100,
        step: 1,
        get: () => this.colorHsv.s,
        set: (v) => {
          this.colorHsv.s = Math.round(clamp(v, 0, 100));
        },
        fmt: (v) => `${Math.round(v)}%`,
      },
      {
        label: '明度 V',
        isHue: false,
        min: 0,
        max: 100,
        step: 1,
        get: () => this.colorHsv.v,
        set: (v) => {
          this.colorHsv.v = Math.round(clamp(v, 0, 100));
        },
        fmt: (v) => `${Math.round(v)}%`,
      },
    ];

    channels.forEach((ch, subIdx) => {
      const sRow = document.createElement('div');
      sRow.className = 'sw-hsv-row';
      const lbl = document.createElement('span');
      lbl.className = 'sw-hsv-label';
      lbl.textContent = ch.label;
      const ctrl = document.createElement('div');
      ctrl.className = 'sw-hsv-ctrl';

      const decBtn = document.createElement('button');
      decBtn.type = 'button';
      decBtn.className = 'sw-ac-step-btn';
      decBtn.textContent = '◀';

      const hit = document.createElement('div');
      hit.className = 'sw-hsv-slider-hit';
      const track = document.createElement('div');
      track.className = ch.isHue ? 'sw-hsv-hue-track' : 'sw-hsv-slider-track';
      const indicator = document.createElement('div');
      indicator.className = ch.isHue ? 'sw-hsv-hue-marker' : 'sw-hsv-slider-fill';
      track.appendChild(indicator);
      hit.appendChild(track);

      const valEl = document.createElement('span');
      valEl.className = 'sw-hsv-val';

      const incBtn = document.createElement('button');
      incBtn.type = 'button';
      incBtn.className = 'sw-ac-step-btn';
      incBtn.textContent = '▶';

      const applyNum = (v: number): void => {
        ch.set(v);
        applyHsvLive();
        this.uiSound.playAdjust();
      };

      decBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setColorSubRow(subIdx, false);
        applyNum(ch.get() - (ch.isHue ? 5 : 3));
      });
      incBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setColorSubRow(subIdx, false);
        applyNum(ch.get() + (ch.isHue ? 5 : 3));
      });
      hit.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        this.setColorSubRow(subIdx, false);
        this.sliderDrag = {
          hitEl: hit,
          min: ch.min,
          max: ch.max,
          step: ch.step,
          apply: applyNum,
        };
        this.updateDraggedSlider(e.clientX);
      });
      sRow.addEventListener('pointerenter', () => {
        this.setColorSubRow(subIdx, true);
      });

      ctrl.append(decBtn, hit, valEl, incBtn);
      sRow.append(lbl, ctrl);
      panel.appendChild(sRow);
      this.hsvSubRowEls.push(sRow);
      channelRefs.push({ fillOrMarker: indicator, valEl });
    });

    // Quick Swatches row (subIdx === 3)
    const swRow = document.createElement('div');
    swRow.className = 'sw-hsv-row';
    const swLabel = document.createElement('span');
    swLabel.className = 'sw-hsv-label';
    swLabel.textContent = '快捷色卡';
    const swWrap = document.createElement('div');
    swWrap.className = 'sw-hsv-swatches';

    AC_QUICK_SWATCHES.forEach((hex, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sw-hsv-swatch';
      btn.style.backgroundColor = hex;
      btn.setAttribute('aria-label', hex.toUpperCase());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setColorSubRow(3, false);
        this.swatchIndex = idx;
        this.colorHsv = hexToHsv(hex);
        applyHsvLive();
        this.uiSound.playConfirm();
      });
      swWrap.appendChild(btn);
      this.hsvSwatchEls.push(btn);
    });

    swRow.addEventListener('pointerenter', () => {
      this.setColorSubRow(3, true);
    });
    swRow.append(swLabel, swWrap);
    panel.appendChild(swRow);
    this.hsvSubRowEls.push(swRow);

    const refreshHsvUi = (): void => {
      const curHex = hsvToHex(this.colorHsv.h, this.colorHsv.s, this.colorHsv.v).toUpperCase();
      previewBox.style.backgroundColor = curHex;
      hexReadout.textContent = curHex;

      channels.forEach((ch, idx) => {
        const val = ch.get();
        const pct = clamp((val - ch.min) / (ch.max - ch.min), 0, 1) * 100;
        const ref = channelRefs[idx];
        if (ch.isHue) {
          ref.fillOrMarker.style.left = `${pct.toFixed(2)}%`;
        } else {
          ref.fillOrMarker.style.width = `${pct.toFixed(2)}%`;
        }
        ref.valEl.textContent = ch.fmt(val);
      });

      this.hsvSubRowEls.forEach((el, idx) => {
        el.classList.toggle('is-sub-selected', idx === this.colorSubRow);
      });
      this.hsvSwatchEls.forEach((el, idx) => {
        el.classList.toggle(
          'is-swatch-focused',
          this.colorSubRow === 3 && idx === this.swatchIndex
        );
      });
    };

    this.hsvRefresh = refreshHsvUi;
    this.hsvPanelEl = panel;
    rowEl.after(panel);
    refreshHsvUi();
    this.descBarEl.textContent = '使用方向键或拖动滑块实时调节 HSV 颜色，按 ESC / B 返回颜色列表。';
    panel.scrollIntoView({ block: 'nearest' });
    this.updateScrollIndicators();
  }

  private setColorSubRow(idx: number, playSound: boolean): void {
    if (this.openColorKey === null) return;
    const clamped = clamp(idx, 0, 3);
    if (clamped === this.colorSubRow) return;
    this.colorSubRow = clamped;
    this.hsvRefresh?.();
    if (playSound) {
      this.uiSound.playHover();
    }
  }

  private closeColorPicker(restoreDesc: boolean): void {
    if (this.hsvPanelEl) {
      this.hsvPanelEl.remove();
      this.hsvPanelEl = null;
    }
    if (this.openColorRowEl) {
      this.openColorRowEl.classList.remove('is-color-open');
      this.openColorRowEl = null;
    }
    this.openColorKey = null;
    this.hsvSubRowEls = [];
    this.hsvSwatchEls = [];
    this.hsvRefresh = null;
    this.sliderDrag = null;
    if (restoreDesc) {
      this.updateSelectionVisuals(false);
      this.updateScrollIndicators();
    }
  }

  private switchTab(tab: TabId): void {
    if (tab === this.activeTab) return;
    this.closeColorPicker(false);
    this.activeTab = tab;
    this.selectedIndex = 0;
    this.uiSound.playTab();
    this.renderActiveTab();
  }

  private refreshDynamicRows(): void {
    this.rowRefreshers.forEach((fn) => fn());
    if (this.openColorKey === null) {
      const rowIdx = this.interactiveIndices[this.selectedIndex];
      const row = rowIdx !== undefined ? this.currentRows[rowIdx] : undefined;
      if (row && row.kind !== 'group') {
        this.descBarEl.textContent =
          row.kind === 'action' && row.getDesc ? row.getDesc() : row.desc;
      }
    }
  }

  setAppVersion(version: string): void {
    const clean = version.trim();
    if (!clean) return;
    this.appVersion = clean;
    if (this.visible && this.activeTab === 'SYSTEM') {
      this.refreshDynamicRows();
    }
  }

  private triggerUpdateAction(): void {
    if (this.updateStatus === 'checking') {
      return;
    }
    if (this.updateStatus === 'update-available' && this.releaseUrl) {
      void this.onOpenReleaseUrl?.(this.releaseUrl);
      return;
    }
    if (!this.onCheckForUpdates) {
      return;
    }
    this.updateStatus = 'checking';
    this.refreshDynamicRows();

    void this.onCheckForUpdates().then(
      (res) => {
        if (this.disposed) return;
        if (res.currentVersion && res.currentVersion.trim()) {
          this.appVersion = res.currentVersion.trim();
        }
        if (res.status === 'update-available' && res.hasUpdate && res.latestVersion) {
          this.updateStatus = 'update-available';
          this.latestVersion = res.latestVersion;
          this.releaseUrl = res.releaseUrl;
        } else if (res.status === 'up-to-date' || res.status === 'no-release') {
          this.updateStatus = 'up-to-date';
          this.latestVersion = res.latestVersion;
          this.releaseUrl = res.releaseUrl;
        } else {
          this.updateStatus = 'error';
          this.latestVersion = null;
          this.releaseUrl = null;
        }
        if (this.visible && this.activeTab === 'SYSTEM') {
          this.refreshDynamicRows();
        }
      },
      () => {
        if (this.disposed) return;
        this.updateStatus = 'error';
        this.latestVersion = null;
        this.releaseUrl = null;
        if (this.visible && this.activeTab === 'SYSTEM') {
          this.refreshDynamicRows();
        }
      }
    );
  }

  setLyricCandidates(candidates: LyricsCandidate[], selectedId: number | null): void {
    this.lyricCandidates = candidates;
    this.selectedLyricCandidateId = selectedId;
    if (this.visible && this.activeTab === 'SYSTEM') {
      this.renderActiveTab();
    }
  }

  setAudioProcesses(list: AudioProcessInfo[]): void {
    this.audioProcesses = list;
    if (
      this.params.audioInputSource === 'process' &&
      !this.params.externalProcessName &&
      list.length > 0
    ) {
      this.params.externalProcessName = list[0].name;
      this.emitChange();
    }
    if (this.visible && this.activeTab === 'SYSTEM') {
      this.renderActiveTab();
    }
  }

  setInputIconKind(kind: ActiveInputKind): void {
    const isGamepad = kind !== 'keyboard';
    this.qHintEl.innerHTML = renderInputPromptHtml(kind, 'lb', '[Q]', 'sw-opt-tab-key-text');
    this.eHintEl.innerHTML = renderInputPromptHtml(kind, 'rb', '[E]', 'sw-opt-tab-key-text');
    for (const entry of this.footerEntries) {
      const hidden = Boolean(entry.gamepadOnly && !isGamepad);
      entry.btn.classList.toggle('is-hidden-item', hidden);
      entry.dot?.classList.toggle('is-hidden-item', hidden);
      if (hidden) continue;
      entry.keySlot.innerHTML = renderInputPromptHtml(
        kind,
        entry.glyph,
        entry.keyboardText,
        'sw-opt-foot-key'
      );
    }
  }

  stepTab(dir: 1 | -1): void {
    const idx = TABS.indexOf(this.activeTab);
    this.switchTab(TABS[cycleIndex(idx, TABS.length, dir)]);
  }

  moveSelection(dir: 1 | -1): void {
    if (this.openColorKey !== null) {
      const next = cycleIndex(this.colorSubRow, 4, dir);
      this.setColorSubRow(next, true);
      return;
    }
    if (this.rowElements.length === 0) return;
    this.selectListPosition(cycleIndex(this.selectedIndex, this.rowElements.length, dir), true, true);
  }

  adjustSelection(dir: 1 | -1, fine = false): void {
    this.adjustSelectedRow(dir, fine);
  }

  activateSelection(): void {
    this.activateSelectedRow();
  }

  handleBackAction(): void {
    if (this.openColorKey !== null) {
      this.uiSound.playBack();
      this.closeColorPicker(true);
      return;
    }
    this.setVisible(false);
  }

  cycleCameraMode(dir: 1 | -1): CameraModeOverride {
    const idx = CAMERA_MODE_LIST.findIndex((o) => o.value === this.params.cameraMode);
    const next = CAMERA_MODE_LIST[cycleIndex(idx, CAMERA_MODE_LIST.length, dir)].value;
    this.params.cameraMode = next;
    this.emitChange();
    if (this.visible && this.activeTab === 'CAMERA') {
      this.rowRefreshers.forEach((fn) => fn());
    }
    return next;
  }

  resetCurrentTab(): void {
    const defaults = getPresetByName(this.presetName).params;
    for (const row of this.currentRows) {
      if (row.kind === 'slider') {
        this.params[row.key] = defaults[row.key] as never;
      } else if (row.kind === 'toggle') {
        this.params[row.key] = defaults[row.key] as never;
      } else if (row.kind === 'color') {
        this.params.palette[row.paletteKey] = defaults.palette[row.paletteKey];
      } else if (row.kind === 'selector' && row.resetKey) {
        this.params[row.resetKey] = defaults[row.resetKey] as never;
      }
    }
    if (this.activeTab === 'PRESETS') {
      const base = getPresetByName(DEFAULT_PRESET_NAME);
      this.presetName = base.name;
      applyVisualPresetParams(this.params, base.params);
      this.renderActiveTab();
    } else {
      this.rowRefreshers.forEach((fn) => fn());
    }
    this.emitChange();
    this.uiSound.playConfirm();
    this.showToast('已重置当前页');
  }

  private exportJsonFile(): void {
    try {
      const text = serializeTuningJson(this.presetName, this.params);
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vox-caeli-config.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      this.showToast('已导出配置');
    } catch {
      this.showToast('导出失败');
    }
  }

  private readonly handleImportFile = (): void => {
    const file = this.importInput.files?.[0];
    this.importInput.value = '';
    if (!file) return;
    void file.text().then((text) => {
      const parsed = parseTuningJson(text);
      if (!parsed) {
        this.showToast('配置格式无效');
        return;
      }
      this.presetName = parsed.presetName;
      applyVisualPresetParams(this.params, parsed.params);
      this.emitChange();
      this.renderActiveTab();
      this.uiSound.playConfirm();
      this.showToast('已导入配置');
    });
  };

  private showToast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.add('is-visible');
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('is-visible');
      this.toastTimer = null;
    }, 1800);
  }

  private bindGlobalEvents(): void {
    const signal = this.abortController.signal;
    window.addEventListener('keydown', this.handleKeyDown, { signal });
    window.addEventListener('pointermove', this.handlePointerMove, { signal });
    window.addEventListener('pointerup', this.handlePointerUp, { signal });
    window.addEventListener('pointercancel', this.handlePointerUp, { signal });
    window.addEventListener('resize', this.handleResize, { signal });
    this.listEl.addEventListener('scroll', this.handleScroll, { signal, passive: true });
    this.listEl.addEventListener('wheel', this.handleListWheel, { signal, passive: true });
  }

  private readonly handleListWheel = (): void => {
    this.lastWheelMs = performance.now();
  };

  private readonly handleScroll = (): void => {
    this.updateScrollIndicators();
  };

  private readonly handleResize = (): void => {
    if (this.visible) {
      this.updateScrollIndicators();
    }
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (!this.sliderDrag) return;
    this.updateDraggedSlider(event.clientX);
  };

  private readonly handlePointerUp = (): void => {
    this.sliderDrag = null;
  };

  private updateDraggedSlider(clientX: number): void {
    if (!this.sliderDrag) return;
    const { hitEl, min, max, apply } = this.sliderDrag;
    const rect = hitEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = clamp((clientX - rect.left) / rect.width, 0, 1);
    apply(min + frac * (max - min));
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (this.disposed || !this.visible) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.code === 'F2') {
      if (event.repeat) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.setVisible(false);
      return;
    }

    if (event.code === 'Escape') {
      if (event.repeat) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.handleBackAction();
      return;
    }

    switch (event.code) {
      case 'KeyQ':
        if (event.repeat) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.stepTab(-1);
        break;
      case 'KeyE':
        if (event.repeat) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.stepTab(1);
        break;
      case 'KeyR':
        if (event.repeat) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.closeColorPicker(false);
        this.resetCurrentTab();
        break;
      case 'ArrowUp':
        event.preventDefault();
        event.stopImmediatePropagation();
        this.moveSelection(-1);
        break;
      case 'ArrowDown':
        event.preventDefault();
        event.stopImmediatePropagation();
        this.moveSelection(1);
        break;
      case 'ArrowLeft':
      case 'ArrowRight': {
        event.preventDefault();
        event.stopImmediatePropagation();
        const dir: 1 | -1 = event.code === 'ArrowRight' ? 1 : -1;
        this.adjustSelectedRow(dir, event.shiftKey);
        break;
      }
      case 'Enter':
        if (event.repeat) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.activateSelectedRow();
        break;
      default:
        break;
    }
  };

  private adjustSelectedRow(dir: 1 | -1, fine: boolean): void {
    // Secondary focus layer: HSV color picker
    if (this.openColorKey !== null) {
      if (this.colorSubRow === 0) {
        this.colorHsv.h = (this.colorHsv.h + dir * (fine ? 1 : 5) + 360) % 360;
      } else if (this.colorSubRow === 1) {
        this.colorHsv.s = clamp(this.colorHsv.s + dir * (fine ? 1 : 3), 0, 100);
      } else if (this.colorSubRow === 2) {
        this.colorHsv.v = clamp(this.colorHsv.v + dir * (fine ? 1 : 3), 0, 100);
      } else {
        this.swatchIndex = cycleIndex(this.swatchIndex, AC_QUICK_SWATCHES.length, dir);
        this.colorHsv = hexToHsv(AC_QUICK_SWATCHES[this.swatchIndex]);
      }
      this.params.palette[this.openColorKey] = hsvToHex(
        this.colorHsv.h,
        this.colorHsv.s,
        this.colorHsv.v
      );
      this.rowRefreshers[this.selectedIndex]?.();
      this.hsvRefresh?.();
      this.emitChange();
      this.uiSound.playAdjust();
      return;
    }

    const rowIdx = this.interactiveIndices[this.selectedIndex];
    const row = rowIdx !== undefined ? this.currentRows[rowIdx] : undefined;
    if (!row) return;

    if (row.kind === 'slider') {
      const mul = fine ? 1 : 2;
      const decimals = row.decimals ?? (row.step < 0.01 ? 4 : row.step < 0.1 ? 2 : 1);
      const next = clamp(
        snapStep(Number(this.params[row.key]) + dir * row.step * mul, row.step),
        row.min,
        row.max
      );
      this.params[row.key] = Number(next.toFixed(Math.max(decimals, 4))) as never;
      this.rowRefreshers[this.selectedIndex]?.();
      this.emitChange();
      this.uiSound.playAdjust();
    } else if (row.kind === 'toggle') {
      this.params[row.key] = !this.params[row.key] as never;
      this.rowRefreshers[this.selectedIndex]?.();
      this.emitChange();
      this.uiSound.playAdjust();
    } else if (row.kind === 'selector') {
      row.cycle(dir);
      this.rowRefreshers[this.selectedIndex]?.();
      this.emitChange();
      this.uiSound.playAdjust();
    }
  }

  private activateSelectedRow(): void {
    if (this.openColorKey !== null) {
      if (this.colorSubRow === 3) {
        const hex = AC_QUICK_SWATCHES[this.swatchIndex];
        this.colorHsv = hexToHsv(hex);
        this.params.palette[this.openColorKey] = hex;
        this.rowRefreshers[this.selectedIndex]?.();
        this.hsvRefresh?.();
        this.emitChange();
        this.uiSound.playConfirm();
        return;
      }
      this.uiSound.playConfirm();
      this.closeColorPicker(true);
      return;
    }

    const rowIdx = this.interactiveIndices[this.selectedIndex];
    const row = rowIdx !== undefined ? this.currentRows[rowIdx] : undefined;
    if (!row) return;

    if (row.kind === 'action') {
      this.uiSound.playConfirm();
      row.run();
    } else if (row.kind === 'toggle' || row.kind === 'selector') {
      this.adjustSelectedRow(1, false);
    } else if (row.kind === 'color') {
      const rowEl = this.rowElements[this.selectedIndex];
      if (rowEl) {
        this.uiSound.playConfirm();
        this.openColorPicker(row.paletteKey, rowEl, this.selectedIndex);
      }
    }
  }

  private emitChange(): void {
    const snapshot = cloneParams(this.params);
    for (const listener of [...this.changeListeners]) {
      listener(snapshot);
    }
  }

  setVisible(visible: boolean): void {
    if (this.disposed || this.visible === visible) return;
    this.visible = visible;
    this.root.classList.toggle('is-open', visible);
    if (visible) {
      this.uiSound.playTab();
      window.requestAnimationFrame(() => this.updateScrollIndicators());
    } else {
      this.closeColorPicker(false);
      this.uiSound.playBack();
    }
    for (const listener of [...this.visibilityListeners]) {
      listener(visible);
    }
  }

  toggle(): boolean {
    this.setVisible(!this.visible);
    return this.visible;
  }

  isVisible(): boolean {
    return this.visible;
  }

  getParams(): VisualTuningParams {
    return cloneParams(this.params);
  }

  getPresetName(): string {
    return this.presetName;
  }

  setFullscreenState(fullscreen: boolean): void {
    this.isFullscreen = fullscreen;
    if (this.visible && this.activeTab === 'SYSTEM') {
      this.rowRefreshers.forEach((fn) => fn());
    }
  }

  applyExternalTuning(presetName: string, params: VisualTuningParams): void {
    this.presetName = presetName;
    Object.assign(this.params, cloneParams(params));
    if (this.visible) {
      this.renderActiveTab();
    }
    this.emitChange();
  }

  onChange(callback: ChangeListener): void {
    this.changeListeners.push(callback);
  }

  onVisibilityChange(callback: VisibilityListener): void {
    this.visibilityListeners.push(callback);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.closeColorPicker(false);
    this.abortController.abort();
    this.root.remove();
    this.importInput.remove();
    this.changeListeners = [];
    this.visibilityListeners = [];
  }
}
