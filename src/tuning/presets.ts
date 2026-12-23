import type { AtmospherePreset, ColorPalette, VisualTuningParams } from '../types/tuning';

export const DEFAULT_PRESET_NAME = 'AC8 Midnight Indigo';

const STORAGE_KEY = 'voxcaeli.tuning.v11';
const LEGACY_STORAGE_KEY = 'stratowave.tuning.v11';

export const ATMOSPHERE_PRESETS: AtmospherePreset[] = [
  {
    name: 'AC8 Midnight Indigo',
    params: {
      waveScrollSpeed: 30,
      peakScale: 23.0,
      noiseFloor: 0.2,
      contrastGamma: 1.85,
      transientFlux: 1.0,
      localContrast: 1.0,
      ridgeSmoothness: 0.65,
      showSpectrumBars: true,
      barBrightness: 0.68,
      spectrumLineOpacity: 0.85,
      spectrumLineGlow: 1.4,
      spectrumSensitivity: 1.25,
      spectrumReleaseDamping: 0.88,
      upperPointSize: 2.15,
      lowerOpacity: 0.3,
      lowerWaveRatio: 0.22,
      layerVerticalGap: 0.12,
      datumMode: 'gentle-ripple',
      density: 'medium',
      cameraMinClearance: 6.5,
      sourceDistance: 105,
      flightSpeed: 1.0,
      maxRollDeg: 20.0,
      dynamicFovStrength: 1.0,
      kickCameraImpact: 1.0,
      cameraSmoothness: 1.15,
      airDrift: 1.0,
      cameraMode: 'auto',
      camSwitchStyle: 'glide',
      camSwitchInterval: 12,
      rgbSaturation: 1.35,
      musicColorReact: 1.2,
      colorFlowSpeed: 0.65,
      poolIntensity: 1.35,
      waveColorPulse: 1.25,
      beatFlashGain: 1.25,
      valleyDimming: 0.68,
      showSandboxFrame: true,
      gridOpacity: 1.0,
      auroraIntensity: 0.45,
      windStreaksIntensity: 0.5,
      choirSkyBreath: 1.0,
      fogDensity: 0.0034,
      bloomStrength: 0.52,
      bloomThreshold: 0.84,
      vignetteStrength: 0.24,
      lensFlareMode: 'subtle',
      fpsCap: 60,
      autoHideHud: false,
      uiSoundEnabled: true,
      inputIconMode: 'auto',
      audioInputSource: 'local',
      externalProcessName: '',
      externalLatencyMs: 0,
      externalInputGain: 1.0,
      externalLyricStyle: 'cinema-focus',
      lyricShowTranslation: true,
      lyricOffsetMs: 0,
      palette: {
        skyZenith: '#02050d',
        skyHorizon: '#050a18',
        valleyColor: '#0f2f72',
        slopeColor: '#00d9b8',
        peakColor: '#ff8826',
        datumColor: '#6b94c8',
      },
    },
  },
  {
    name: 'Stratosphere Aurora',
    params: {
      waveScrollSpeed: 24,
      peakScale: 24.0,
      noiseFloor: 0.19,
      contrastGamma: 1.8,
      transientFlux: 0.9,
      localContrast: 1.05,
      ridgeSmoothness: 0.78,
      showSpectrumBars: true,
      barBrightness: 0.74,
      spectrumLineOpacity: 0.85,
      spectrumLineGlow: 1.4,
      spectrumSensitivity: 1.35,
      spectrumReleaseDamping: 0.9,
      upperPointSize: 2.2,
      lowerOpacity: 0.28,
      lowerWaveRatio: 0.24,
      layerVerticalGap: 0.14,
      datumMode: 'gentle-ripple',
      density: 'medium',
      cameraMinClearance: 7.0,
      sourceDistance: 112,
      flightSpeed: 0.88,
      maxRollDeg: 22.0,
      dynamicFovStrength: 1.1,
      kickCameraImpact: 1.0,
      cameraSmoothness: 1.35,
      airDrift: 1.2,
      cameraMode: 'auto',
      camSwitchStyle: 'glide',
      camSwitchInterval: 14,
      rgbSaturation: 1.45,
      musicColorReact: 1.35,
      colorFlowSpeed: 0.85,
      poolIntensity: 1.5,
      waveColorPulse: 1.3,
      beatFlashGain: 1.15,
      valleyDimming: 0.65,
      showSandboxFrame: true,
      gridOpacity: 0.95,
      auroraIntensity: 0.85,
      windStreaksIntensity: 0.42,
      choirSkyBreath: 1.0,
      fogDensity: 0.003,
      bloomStrength: 0.54,
      bloomThreshold: 0.82,
      vignetteStrength: 0.26,
      lensFlareMode: 'subtle',
      fpsCap: 60,
      autoHideHud: false,
      uiSoundEnabled: true,
      inputIconMode: 'auto',
      audioInputSource: 'local',
      externalProcessName: '',
      externalLatencyMs: 0,
      externalInputGain: 1.0,
      externalLyricStyle: 'cinema-focus',
      lyricShowTranslation: true,
      lyricOffsetMs: 0,
      palette: {
        skyZenith: '#02040e',
        skyHorizon: '#070b1e',
        valleyColor: '#1a2f78',
        slopeColor: '#00f59b',
        peakColor: '#ff3b7f',
        datumColor: '#698ec4',
      },
    },
  },
  {
    name: 'Solaris Low-Alt Wave',
    params: {
      waveScrollSpeed: 34,
      peakScale: 21.5,
      noiseFloor: 0.21,
      contrastGamma: 2.0,
      transientFlux: 1.25,
      localContrast: 1.15,
      ridgeSmoothness: 0.55,
      showSpectrumBars: true,
      barBrightness: 0.66,
      spectrumLineOpacity: 0.85,
      spectrumLineGlow: 1.4,
      spectrumSensitivity: 1.3,
      spectrumReleaseDamping: 0.85,
      upperPointSize: 2.05,
      lowerOpacity: 0.32,
      lowerWaveRatio: 0.2,
      layerVerticalGap: 0.1,
      datumMode: 'gentle-ripple',
      density: 'medium',
      cameraMinClearance: 6.0,
      sourceDistance: 96,
      flightSpeed: 1.28,
      maxRollDeg: 18.0,
      dynamicFovStrength: 1.2,
      kickCameraImpact: 1.0,
      cameraSmoothness: 0.95,
      airDrift: 1.15,
      cameraMode: 'auto',
      camSwitchStyle: 'glide',
      camSwitchInterval: 9,
      rgbSaturation: 1.3,
      musicColorReact: 1.25,
      colorFlowSpeed: 0.95,
      poolIntensity: 1.25,
      waveColorPulse: 1.4,
      beatFlashGain: 1.45,
      valleyDimming: 0.74,
      showSandboxFrame: true,
      gridOpacity: 1.05,
      auroraIntensity: 0.3,
      windStreaksIntensity: 0.85,
      choirSkyBreath: 1.0,
      fogDensity: 0.0034,
      bloomStrength: 0.45,
      bloomThreshold: 0.86,
      vignetteStrength: 0.28,
      lensFlareMode: 'subtle',
      fpsCap: 60,
      autoHideHud: false,
      uiSoundEnabled: true,
      inputIconMode: 'auto',
      audioInputSource: 'local',
      externalProcessName: '',
      externalLatencyMs: 0,
      externalInputGain: 1.0,
      externalLyricStyle: 'cinema-focus',
      lyricShowTranslation: true,
      lyricOffsetMs: 0,
      palette: {
        skyZenith: '#02050c',
        skyHorizon: '#060c1a',
        valleyColor: '#173866',
        slopeColor: '#00e5ff',
        peakColor: '#ff8826',
        datumColor: '#7696b4',
      },
    },
  },
];

export const SYSTEM_ENV_KEYS = [
  'audioInputSource',
  'externalProcessName',
  'externalLatencyMs',
  'externalInputGain',
  'externalLyricStyle',
  'lyricShowTranslation',
  'lyricOffsetMs',
  'fpsCap',
  'density',
  'autoHideHud',
  'uiSoundEnabled',
  'inputIconMode',
] as const;

export function cloneParams(params: VisualTuningParams): VisualTuningParams {
  return {
    ...params,
    palette: { ...params.palette },
  };
}

/**
 * Applies a visual/color/audio-response/camera preset onto target WITHOUT overwriting
 * SYSTEM runtime environment settings (audio input source, external lyrics, fpsCap, etc.).
 */
export function applyVisualPresetParams(
  target: VisualTuningParams,
  source: VisualTuningParams
): void {
  const preserved: Partial<Record<(typeof SYSTEM_ENV_KEYS)[number], unknown>> = {};
  for (const key of SYSTEM_ENV_KEYS) {
    preserved[key] = target[key];
  }
  Object.assign(target, cloneParams(source), preserved);
}

export function getPresetByName(name: string): AtmospherePreset {
  return ATMOSPHERE_PRESETS.find((preset) => preset.name === name) ?? ATMOSPHERE_PRESETS[0];
}

function isValidHex(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

function readNum(source: Record<string, unknown>, key: string, fallback: number): number {
  const val = source[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function sanitizePalette(raw: unknown, fallback: ColorPalette): ColorPalette {
  if (!raw || typeof raw !== 'object') {
    return { ...fallback };
  }
  const src = raw as Record<string, unknown>;
  return {
    skyZenith: isValidHex(src.skyZenith) ? src.skyZenith : fallback.skyZenith,
    skyHorizon: isValidHex(src.skyHorizon) ? src.skyHorizon : fallback.skyHorizon,
    valleyColor: isValidHex(src.valleyColor) ? src.valleyColor : fallback.valleyColor,
    slopeColor: isValidHex(src.slopeColor) ? src.slopeColor : fallback.slopeColor,
    peakColor: isValidHex(src.peakColor) ? src.peakColor : fallback.peakColor,
    datumColor: isValidHex(src.datumColor) ? src.datumColor : fallback.datumColor,
  };
}

function sanitizeTuningObject(
  rawParams: unknown,
  fb: VisualTuningParams
): VisualTuningParams {
  if (!rawParams || typeof rawParams !== 'object') {
    return cloneParams(fb);
  }
  const src = rawParams as Record<string, unknown>;
  const datumMode =
    src.datumMode === 'flat' || src.datumMode === 'gentle-ripple' ? src.datumMode : fb.datumMode;
  const density =
    src.density === 'low' || src.density === 'medium' || src.density === 'high'
      ? src.density
      : fb.density;
  const fpsCap = src.fpsCap === 30 || src.fpsCap === 60 ? src.fpsCap : fb.fpsCap;
  const cameraMode =
    src.cameraMode === 'auto' ||
    src.cameraMode === 'hero-diagonal' ||
    src.cameraMode === 'bar-low-rake' ||
    src.cameraMode === 'crest-side-track' ||
    src.cameraMode === 'banked-orbit' ||
    src.cameraMode === 'high-horizon'
      ? src.cameraMode
      : fb.cameraMode;
  const camSwitchStyle =
    src.camSwitchStyle === 'cut' || src.camSwitchStyle === 'glide'
      ? src.camSwitchStyle
      : fb.camSwitchStyle;
  const inputIconMode =
    src.inputIconMode === 'auto' ||
    src.inputIconMode === 'xbox' ||
    src.inputIconMode === 'playstation' ||
    src.inputIconMode === 'keyboard'
      ? src.inputIconMode
      : fb.inputIconMode;
  const audioInputSource =
    src.audioInputSource === 'local' ||
    src.audioInputSource === 'system' ||
    src.audioInputSource === 'process'
      ? src.audioInputSource
      : fb.audioInputSource;
  const externalProcessName =
    typeof src.externalProcessName === 'string'
      ? src.externalProcessName
      : fb.externalProcessName;
  const lensFlareMode =
    src.lensFlareMode === 'off' ||
    src.lensFlareMode === 'subtle' ||
    src.lensFlareMode === 'cinematic'
      ? src.lensFlareMode
      : fb.lensFlareMode;
  const externalLyricStyle =
    src.externalLyricStyle === 'hud-horizon' || src.externalLyricStyle === 'off'
      ? src.externalLyricStyle
      : src.externalLyricStyle === 'cinema-focus' ||
          src.externalLyricStyle === 'sky-horizon' ||
          src.externalLyricStyle === 'elastic-wingman' ||
          src.externalLyricStyle === 'celestial-ring' ||
          src.externalLyricStyle === 'bottom-center'
        ? 'cinema-focus'
        : fb.externalLyricStyle;

  return {
    waveScrollSpeed: readNum(src, 'waveScrollSpeed', fb.waveScrollSpeed),
    peakScale: readNum(src, 'peakScale', fb.peakScale),
    noiseFloor: readNum(src, 'noiseFloor', fb.noiseFloor),
    contrastGamma: readNum(src, 'contrastGamma', fb.contrastGamma),
    transientFlux: readNum(src, 'transientFlux', fb.transientFlux),
    localContrast: readNum(src, 'localContrast', fb.localContrast),
    ridgeSmoothness: readNum(src, 'ridgeSmoothness', fb.ridgeSmoothness),
    showSpectrumBars:
      typeof src.showSpectrumBars === 'boolean' ? src.showSpectrumBars : fb.showSpectrumBars,
    barBrightness: readNum(src, 'barBrightness', fb.barBrightness),
    spectrumLineOpacity: readNum(src, 'spectrumLineOpacity', fb.spectrumLineOpacity),
    spectrumLineGlow: readNum(src, 'spectrumLineGlow', fb.spectrumLineGlow),
    spectrumSensitivity: readNum(src, 'spectrumSensitivity', fb.spectrumSensitivity),
    spectrumReleaseDamping: readNum(src, 'spectrumReleaseDamping', fb.spectrumReleaseDamping),
    upperPointSize: readNum(src, 'upperPointSize', fb.upperPointSize),
    lowerOpacity: readNum(src, 'lowerOpacity', fb.lowerOpacity),
    lowerWaveRatio: readNum(src, 'lowerWaveRatio', fb.lowerWaveRatio),
    layerVerticalGap: readNum(src, 'layerVerticalGap', fb.layerVerticalGap),
    datumMode,
    density,
    cameraMinClearance: readNum(src, 'cameraMinClearance', fb.cameraMinClearance),
    sourceDistance: readNum(src, 'sourceDistance', fb.sourceDistance),
    flightSpeed: readNum(src, 'flightSpeed', fb.flightSpeed),
    maxRollDeg: readNum(src, 'maxRollDeg', fb.maxRollDeg),
    dynamicFovStrength: readNum(src, 'dynamicFovStrength', fb.dynamicFovStrength),
    kickCameraImpact: readNum(src, 'kickCameraImpact', fb.kickCameraImpact),
    cameraSmoothness: readNum(src, 'cameraSmoothness', fb.cameraSmoothness),
    airDrift: readNum(src, 'airDrift', fb.airDrift),
    cameraMode,
    camSwitchStyle,
    camSwitchInterval: readNum(src, 'camSwitchInterval', fb.camSwitchInterval),
    rgbSaturation: readNum(src, 'rgbSaturation', fb.rgbSaturation),
    musicColorReact: readNum(src, 'musicColorReact', fb.musicColorReact),
    colorFlowSpeed: readNum(src, 'colorFlowSpeed', fb.colorFlowSpeed),
    poolIntensity: readNum(src, 'poolIntensity', fb.poolIntensity),
    waveColorPulse: readNum(src, 'waveColorPulse', fb.waveColorPulse),
    beatFlashGain: readNum(src, 'beatFlashGain', fb.beatFlashGain),
    valleyDimming: readNum(src, 'valleyDimming', fb.valleyDimming),
    showSandboxFrame:
      typeof src.showSandboxFrame === 'boolean' ? src.showSandboxFrame : fb.showSandboxFrame,
    gridOpacity: readNum(src, 'gridOpacity', fb.gridOpacity),
    auroraIntensity: readNum(src, 'auroraIntensity', fb.auroraIntensity),
    windStreaksIntensity: readNum(src, 'windStreaksIntensity', fb.windStreaksIntensity),
    choirSkyBreath: readNum(src, 'choirSkyBreath', fb.choirSkyBreath),
    fogDensity: readNum(src, 'fogDensity', fb.fogDensity),
    bloomStrength: readNum(src, 'bloomStrength', fb.bloomStrength),
    bloomThreshold: readNum(src, 'bloomThreshold', fb.bloomThreshold),
    vignetteStrength: readNum(src, 'vignetteStrength', fb.vignetteStrength),
    lensFlareMode,
    fpsCap,
    autoHideHud: typeof src.autoHideHud === 'boolean' ? src.autoHideHud : fb.autoHideHud,
    uiSoundEnabled: typeof src.uiSoundEnabled === 'boolean' ? src.uiSoundEnabled : fb.uiSoundEnabled,
    inputIconMode,
    audioInputSource,
    externalProcessName,
    externalLatencyMs: readNum(src, 'externalLatencyMs', fb.externalLatencyMs),
    externalInputGain: Math.min(
      2.0,
      Math.max(0.5, readNum(src, 'externalInputGain', fb.externalInputGain))
    ),
    externalLyricStyle,
    lyricShowTranslation:
      typeof src.lyricShowTranslation === 'boolean'
        ? src.lyricShowTranslation
        : fb.lyricShowTranslation,
    lyricOffsetMs: readNum(src, 'lyricOffsetMs', fb.lyricOffsetMs),
    palette: sanitizePalette(src.palette, fb.palette),
  };
}

export function sanitizeTuningPayload(
  raw: unknown
): { presetName: string; params: VisualTuningParams } | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const parsed = raw as { presetName?: unknown; params?: unknown };
  const rawParams =
    parsed.params && typeof parsed.params === 'object' ? parsed.params : parsed;
  const presetName =
    typeof parsed.presetName === 'string' ? parsed.presetName : DEFAULT_PRESET_NAME;
  const base = getPresetByName(presetName);
  return {
    presetName: base.name,
    params: sanitizeTuningObject(rawParams, base.params),
  };
}

export function loadStoredTuning(): { presetName: string; params: VisualTuningParams } {
  const defaultPreset = getPresetByName(DEFAULT_PRESET_NAME);
  try {
    const rawText = window.localStorage.getItem(STORAGE_KEY);
    if (rawText) {
      const migrated = sanitizeTuningPayload(JSON.parse(rawText));
      if (migrated) return migrated;
    }
    // 平滑迁移旧键名 stratowave.tuning.v11 → voxcaeli.tuning.v11
    const legacyText = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyText) {
      const migrated = sanitizeTuningPayload(JSON.parse(legacyText));
      if (migrated) {
        saveStoredTuning(migrated.presetName, migrated.params);
        return migrated;
      }
    }
    return { presetName: defaultPreset.name, params: cloneParams(defaultPreset.params) };
  } catch {
    return { presetName: defaultPreset.name, params: cloneParams(defaultPreset.params) };
  }
}

export function serializeTuningJson(presetName: string, params: VisualTuningParams): string {
  return JSON.stringify(
    {
      version: 11,
      presetName,
      params: cloneParams(params),
    },
    null,
    2
  );
}

export function parseTuningJson(
  jsonText: string
): { presetName: string; params: VisualTuningParams } | null {
  try {
    return sanitizeTuningPayload(JSON.parse(jsonText));
  } catch {
    return null;
  }
}

export function saveStoredTuning(presetName: string, params: VisualTuningParams): void {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ presetName, params: cloneParams(params) })
    );
  } catch {
    // 忽略无痕模式等存储异常
  }
}

export function resetStoredTuning(presetName: string): VisualTuningParams {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // 忽略存储异常
  }
  return cloneParams(getPresetByName(presetName).params);
}
