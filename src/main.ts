import './styles/main.css';
import './styles/hud.css';
import './styles/options.css';

import { AudioSourceManager } from './audio/AudioSourceManager';
import { BrowserLocalAudioProvider } from './audio/BrowserLocalAudioProvider';
import { HudController } from './hud/HudController';
import { StratoWaveScene } from './scene/StratoWaveScene';
import type { VisualTuningParams } from './types/tuning';
import { GamepadManager } from './ui/GamepadManager';
import { OptionsMenu } from './ui/OptionsMenu';
import { UiSoundEngine } from './ui/UiSoundEngine';

const FPS_30_MIN_FRAME_MS = 1000 / 30 - 1;

function showWebglFallback(parent: HTMLElement, error: unknown): void {
  const banner = document.createElement('div');
  banner.className = 'sw-webgl-fallback';
  const detail = error instanceof Error && error.message.length > 0 ? ` (${error.message})` : '';
  banner.textContent = `WebGL 初始化失败：请启用浏览器硬件加速或更换支持 WebGL 的浏览器。${detail}`;
  parent.appendChild(banner);
}

async function bootstrap(): Promise<void> {
  const app = document.getElementById('app') ?? document.body;

  const localProvider = new BrowserLocalAudioProvider();
  const audioManager = new AudioSourceManager();
  await audioManager.setProvider(localProvider);

  const uiSound = new UiSoundEngine();

  let scene: StratoWaveScene | null = null;
  const optionsMenu = new OptionsMenu(app, uiSound, {
    onNextShot: () => scene?.nextCameraShot(),
  });
  let currentParams: VisualTuningParams = optionsMenu.getParams();
  uiSound.setEnabled(currentParams.uiSoundEnabled);

  try {
    scene = new StratoWaveScene(app, currentParams);
  } catch (error) {
    showWebglFallback(app, error);
  }

  const hud = new HudController(app, localProvider, {
    onToggleTuning: () => optionsMenu.toggle(),
    onCycleCameraMode: (dir) => {
      const mode = optionsMenu.cycleCameraMode(dir);
      hud.setCameraMode(mode);
    },
    autoHideHud: currentParams.autoHideHud,
    uiSound,
    initialCameraMode: currentParams.cameraMode,
  });

  const gamepadManager = new GamepadManager({
    isOptionsOpen: () => optionsMenu.isVisible(),
    onIconKindChange: (kind) => {
      hud.setInputIconKind(kind);
      optionsMenu.setInputIconKind(kind);
    },
    onCameraLook: (x, y) => {
      scene?.setCameraLookInput(x, y);
    },
    onTogglePlay: () => {
      uiSound.playConfirm();
      void localProvider.togglePlay();
    },
    onToggleHud: () => {
      uiSound.playBack();
      hud.toggleHudVisibility();
    },
    onCycleLoop: () => {
      uiSound.playAdjust();
      localProvider.cycleLoopMode();
    },
    onToggleShuffle: () => {
      uiSound.playAdjust();
      localProvider.toggleShuffle();
    },
    onTrackStep: (dir) => {
      uiSound.playHover();
      if (dir < 0) {
        void localProvider.prev();
      } else {
        void localProvider.next();
      }
    },
    onAnalogSeek: (deltaSec) => {
      hud.seekBy(deltaSec);
    },
    onCycleCameraMode: (dir) => {
      uiSound.playTab();
      const mode = optionsMenu.cycleCameraMode(dir);
      hud.setCameraMode(mode);
    },
    onOpenOptions: () => {
      optionsMenu.setVisible(true);
    },
    onOptionsTab: (dir) => {
      optionsMenu.stepTab(dir);
    },
    onOptionsMove: (dir) => {
      optionsMenu.moveSelection(dir);
    },
    onOptionsAdjust: (dir) => {
      optionsMenu.adjustSelection(dir, false);
    },
    onOptionsConfirm: () => {
      optionsMenu.activateSelection();
    },
    onOptionsResetTab: () => {
      optionsMenu.resetCurrentTab();
    },
    onOptionsBack: () => {
      optionsMenu.handleBackAction();
    },
    onCloseOptions: () => {
      optionsMenu.setVisible(false);
    },
  });
  gamepadManager.setIconMode(currentParams.inputIconMode);

  optionsMenu.onChange((nextParams) => {
    currentParams = nextParams;
    scene?.applyTuning(currentParams);
    hud.setAutoHideEnabled(currentParams.autoHideHud);
    hud.setCameraMode(currentParams.cameraMode);
    uiSound.setEnabled(currentParams.uiSoundEnabled);
    gamepadManager.setIconMode(currentParams.inputIconMode);
  });

  optionsMenu.onVisibilityChange((open) => {
    hud.setTuningPanelOpen(open);
  });

  const handleResize = (): void => {
    if (!scene) {
      return;
    }
    scene.resize(Math.max(1, window.innerWidth), Math.max(1, window.innerHeight));
  };
  window.addEventListener('resize', handleResize);

  let lastTimeMs = 0;
  let lastRenderMs = 0;
  let elapsedTime = 0;
  let rafId = 0;
  let stopped = false;

  const renderFrame = (nowMs: number): void => {
    if (stopped) {
      return;
    }
    rafId = window.requestAnimationFrame(renderFrame);

    if (document.hidden) {
      lastTimeMs = 0;
      return;
    }

    if (lastTimeMs === 0) {
      lastTimeMs = nowMs;
    }

    if (
      currentParams.fpsCap === 30 &&
      lastRenderMs !== 0 &&
      nowMs - lastRenderMs < FPS_30_MIN_FRAME_MS
    ) {
      return;
    }

    const dt = Math.min((nowMs - lastTimeMs) / 1000, 0.1);
    lastTimeMs = nowMs;
    lastRenderMs = nowMs;
    elapsedTime += dt;

    gamepadManager.update(nowMs, dt);

    const frame = audioManager.update(
      dt,
      currentParams.spectrumSensitivity,
      currentParams.spectrumReleaseDamping
    );
    scene?.render(dt, elapsedTime, frame, currentParams);
    hud.updateVisuals(frame);
  };

  rafId = window.requestAnimationFrame(renderFrame);

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    stopped = true;
    window.cancelAnimationFrame(rafId);
    window.removeEventListener('resize', handleResize);
    window.removeEventListener('beforeunload', cleanup);
    gamepadManager.dispose();
    hud.dispose();
    optionsMenu.dispose();
    uiSound.dispose();
    if (scene) {
      scene.dispose();
      scene = null;
    }
    audioManager.dispose();
  };

  window.addEventListener('beforeunload', cleanup);
}

void bootstrap();
