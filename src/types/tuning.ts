export type DatumMode = 'flat' | 'gentle-ripple';

export type DensityPreset = 'low' | 'medium' | 'high';

export type CameraModeOverride =
  | 'auto'
  | 'hero-diagonal'
  | 'bar-low-rake'
  | 'crest-side-track'
  | 'banked-orbit'
  | 'high-horizon';

export type CamSwitchStyle = 'cut' | 'glide';

export type InputIconMode = 'auto' | 'xbox' | 'playstation' | 'keyboard';

export type AudioInputSource = 'local' | 'system' | 'process';

export type ExternalLyricStyle = 'cinema-focus' | 'hud-horizon' | 'off';

export type LensFlareMode = 'off' | 'subtle' | 'cinematic';

export interface ColorPalette {
  skyZenith: string;
  skyHorizon: string;
  valleyColor: string;
  slopeColor: string;
  peakColor: string;
  datumColor: string;
}

export interface VisualTuningParams {
  // 波浪传播与前沿频谱光丝
  waveScrollSpeed: number;
  peakScale: number;
  noiseFloor: number;
  contrastGamma: number;
  transientFlux: number;
  localContrast: number;
  ridgeSmoothness: number;
  showSpectrumBars: boolean;
  barBrightness: number;
  spectrumLineOpacity: number;
  spectrumLineGlow: number;
  spectrumSensitivity: number;
  spectrumReleaseDamping: number;

  // 双层点阵形态
  upperPointSize: number;
  lowerOpacity: number;
  lowerWaveRatio: number;
  layerVerticalGap: number;
  datumMode: DatumMode;
  density: DensityPreset;

  // 巡航与相机
  cameraMinClearance: number;
  sourceDistance: number;
  flightSpeed: number;
  maxRollDeg: number;
  dynamicFovStrength: number;
  kickCameraImpact: number;
  cameraSmoothness: number;
  airDrift: number;
  cameraMode: CameraModeOverride;
  camSwitchStyle: CamSwitchStyle;
  camSwitchInterval: number;

  // 音乐 RGB 色彩系统
  rgbSaturation: number;
  musicColorReact: number;
  colorFlowSpeed: number;
  poolIntensity: number;
  waveColorPulse: number;
  beatFlashGain: number;
  valleyDimming: number;

  // 沙盘与氛围
  showSandboxFrame: boolean;
  gridOpacity: number;
  auroraIntensity: number;
  windStreaksIntensity: number;
  choirSkyBreath: number;

  // 大气与后处理
  fogDensity: number;
  bloomStrength: number;
  bloomThreshold: number;
  vignetteStrength: number;
  lensFlareMode: LensFlareMode;
  fpsCap: 30 | 60;
  autoHideHud: boolean;
  uiSoundEnabled: boolean;
  inputIconMode: InputIconMode;
  audioInputSource: AudioInputSource;
  externalProcessName: string;
  externalLatencyMs: number;
  externalInputGain: number;
  externalLyricStyle: ExternalLyricStyle;
  lyricShowTranslation: boolean;
  lyricOffsetMs: number;
  palette: ColorPalette;
}

export interface AtmospherePreset {
  name: string;
  params: VisualTuningParams;
}
