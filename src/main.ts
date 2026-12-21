import './styles/main.css';
import './styles/hud.css';
import './styles/options.css';
import './styles/titlebar.css';

import { AudioSourceManager } from './audio/AudioSourceManager';
import { BrowserLocalAudioProvider } from './audio/BrowserLocalAudioProvider';
import {
  getFullscreenState,
  isTauriRuntime,
  loadDesktopState,
  notifyFrontendReady,
  pickAudioFilesDialog,
  pickAudioFolderDialog,
  saveDesktopLibrary,
  saveDesktopTuning,
  scanAudioPaths,
  setFullscreenState,
  subscribeNativeDragDrop,
  subscribeWindowSleep,
  toggleFullscreenState,
} from './desktop/tauriBridge';
import { HudController } from './hud/HudController';
import { StratoWaveScene } from './scene/StratoWaveScene';
import { sanitizeTuningPayload, saveStoredTuning } from './tuning/presets';
import type { VisualTuningParams } from './types/tuning';
import { GamepadManager } from './ui/GamepadManager';
import { OptionsMenu } from './ui/OptionsMenu';
import { UiSoundEngine } from './ui/UiSoundEngine';
import { WindowTitleBar } from './ui/WindowTitleBar';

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
  const inTauri = isTauriRuntime();

  const localProvider = new BrowserLocalAudioProvider();
  const audioManager = new AudioSourceManager();
  await audioManager.setProvider(localProvider);

  const uiSound = new UiSoundEngine();

  let scene: StratoWaveScene | null = null;
  let hudRef: HudController | null = null;
  let optionsRef: OptionsMenu | null = null;
  let windowTitleBar: WindowTitleBar | null = null;

  const syncFullscreen = async (next: boolean): Promise<void> => {
    const applied = await setFullscreenState(next);
    optionsRef?.setFullscreenState(applied);
    windowTitleBar?.setFullscreenState(applied);
  };

  const handleToggleFullscreen = (): void => {
    void toggleFullscreenState().then((applied) => {
      optionsRef?.setFullscreenState(applied);
      windowTitleBar?.setFullscreenState(applied);
    });
  };

  const optionsMenu = new OptionsMenu(app, uiSound, {
    onNextShot: () => scene?.nextCameraShot(),
    onToggleFullscreen: (fullscreen) => {
      void syncFullscreen(fullscreen);
    },
  });
  optionsRef = optionsMenu;

  let currentParams: VisualTuningParams = optionsMenu.getParams();
  uiSound.setEnabled(currentParams.uiSoundEnabled);

  try {
    scene = new StratoWaveScene(app, currentParams);
  } catch (error) {
    showWebglFallback(app, error);
  }

  let libSaveTimer: number | null = null;
  let tuningSaveTimer: number | null = null;

  const scheduleLibrarySave = (): void => {
    if (!inTauri) return;
    if (libSaveTimer !== null) {
      window.clearTimeout(libSaveTimer);
    }
    libSaveTimer = window.setTimeout(() => {
      libSaveTimer = null;
      void saveDesktopLibrary(localProvider.getPersistenceSnapshot());
    }, 260);
  };

  const scheduleTuningSave = (): void => {
    saveStoredTuning(optionsMenu.getPresetName(), currentParams);
    if (!inTauri) return;
    if (tuningSaveTimer !== null) {
      window.clearTimeout(tuningSaveTimer);
    }
    tuningSaveTimer = window.setTimeout(() => {
      tuningSaveTimer = null;
      void saveDesktopTuning(optionsMenu.getPresetName(), currentParams);
    }, 320);
  };

  const handleImportFiles = (): void => {
    void pickAudioFilesDialog().then(async (tracks) => {
      if (tracks.length > 0) {
        await localProvider.addNativeTracks(tracks, true);
        scheduleLibrarySave();
      }
    });
  };

  const handleImportFolder = (): void => {
    void pickAudioFolderDialog().then(async (tracks) => {
      if (tracks.length > 0) {
        await localProvider.addNativeTracks(tracks, true);
        scheduleLibrarySave();
      }
    });
  };

  const hud = new HudController(app, localProvider, {
    onToggleTuning: () => optionsMenu.toggle(),
    onCycleCameraMode: (dir) => {
      const mode = optionsMenu.cycleCameraMode(dir);
      hud.setCameraMode(mode);
    },
    onImportFiles: inTauri ? handleImportFiles : undefined,
    onImportFolder: inTauri ? handleImportFolder : undefined,
    onToggleFullscreen: handleToggleFullscreen,
    autoHideHud: currentParams.autoHideHud,
    uiSound,
    initialCameraMode: currentParams.cameraMode,
  });
  hudRef = hud;

  const unsubscribeLibTrack = localProvider.onTrackChange(() => {
    scheduleLibrarySave();
  });
  const unsubscribeLibState = localProvider.onPlaybackStateChange(() => {
    scheduleLibrarySave();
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
      hud.confirmTrackCursor();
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
      hud.moveTrackCursor(dir);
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
    scheduleTuningSave();
  });

  optionsMenu.onVisibilityChange((open) => {
    hud.setTuningPanelOpen(open);
    windowTitleBar?.setOptionsOpen(open);
  });

  if (inTauri) {
    app.classList.add('is-desktop-frameless');
    windowTitleBar = new WindowTitleBar(app, uiSound, {
      onToggleFullscreen: handleToggleFullscreen,
    });
    windowTitleBar.setOptionsOpen(optionsMenu.isVisible());
  }

  // 同步全屏状态与 Tauri 持久化配置 / 歌单
  const initFullscreen = await getFullscreenState();
  optionsMenu.setFullscreenState(initFullscreen);
  windowTitleBar?.setFullscreenState(initFullscreen);

  let unlistenDragDrop: (() => void) | null = null;
  if (inTauri) {
    const persisted = await loadDesktopState();
    if (persisted) {
      optionsMenu.setFullscreenState(persisted.fullscreen);
      windowTitleBar?.setFullscreenState(persisted.fullscreen);
      const restoredTuning = sanitizeTuningPayload(persisted.tuning);
      if (restoredTuning) {
        optionsMenu.applyExternalTuning(restoredTuning.presetName, restoredTuning.params);
      } else {
        // 首次进入桌面版：将已迁移的 localStorage 配置同步写入应用数据目录
        void saveDesktopTuning(optionsMenu.getPresetName(), currentParams);
      }

      if (persisted.tracks.length > 0) {
        localProvider.restoreLibrary(persisted.tracks, {
          trackIndex: persisted.library.trackIndex,
          volume: persisted.library.volume,
          loopMode:
            persisted.library.loopMode === 'all' ||
            persisted.library.loopMode === 'one' ||
            persisted.library.loopMode === 'off'
              ? persisted.library.loopMode
              : 'all',
          shuffle: persisted.library.shuffle,
        });
      }
    }

    unlistenDragDrop = await subscribeNativeDragDrop({
      onEnter: () => hudRef?.setDropOverlayActive(true),
      onLeave: () => hudRef?.setDropOverlayActive(false),
      onDrop: (paths) => {
        void scanAudioPaths(paths).then(async (tracks) => {
          if (tracks.length > 0) {
            await localProvider.addNativeTracks(tracks, true);
            scheduleLibrarySave();
          }
        });
      },
    });
  }

  const handleResize = (): void => {
    if (!scene) {
      return;
    }
    scene.resize(Math.max(1, window.innerWidth), Math.max(1, window.innerHeight));
    void getFullscreenState().then((full) => {
      optionsMenu.setFullscreenState(full);
      windowTitleBar?.setFullscreenState(full);
    });
  };
  window.addEventListener('resize', handleResize);

  const handleFullscreenChange = (): void => {
    void getFullscreenState().then((full) => {
      optionsMenu.setFullscreenState(full);
      windowTitleBar?.setFullscreenState(full);
    });
  };
  document.addEventListener('fullscreenchange', handleFullscreenChange);

  // ---------------------------------------------------------------------------
  // Zero-GPU Background Sleep Render Loop (audio continues uninterrupted)
  // ---------------------------------------------------------------------------
  let lastTimeMs = 0;
  let lastRenderMs = 0;
  let elapsedTime = 0;
  let rafId = 0;
  let sleeping = false;
  let firstFrameRevealed = false;
  let stopped = false;

  const stopLoop = (): void => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const renderFrame = (nowMs: number): void => {
    if (stopped || sleeping) {
      rafId = 0;
      return;
    }
    rafId = window.requestAnimationFrame(renderFrame);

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

    if (!firstFrameRevealed) {
      firstFrameRevealed = true;
      void notifyFrontendReady();
    }
  };

  const startLoop = (): void => {
    if (stopped || sleeping || rafId !== 0) return;
    lastTimeMs = 0;
    lastRenderMs = 0;
    rafId = window.requestAnimationFrame(renderFrame);
  };

  const unlistenSleep = await subscribeWindowSleep((shouldSleep) => {
    if (sleeping === shouldSleep) return;
    sleeping = shouldSleep;
    if (sleeping) {
      stopLoop();
    } else {
      startLoop();
    }
  });

  if (!sleeping) {
    startLoop();
  }

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    stopped = true;
    stopLoop();
    if (libSaveTimer !== null) {
      window.clearTimeout(libSaveTimer);
      libSaveTimer = null;
    }
    if (tuningSaveTimer !== null) {
      window.clearTimeout(tuningSaveTimer);
      tuningSaveTimer = null;
    }
    window.removeEventListener('resize', handleResize);
    window.removeEventListener('beforeunload', cleanup);
    document.removeEventListener('fullscreenchange', handleFullscreenChange);
    unsubscribeLibTrack();
    unsubscribeLibState();
    unlistenDragDrop?.();
    unlistenSleep();
    gamepadManager.dispose();
    windowTitleBar?.dispose();
    windowTitleBar = null;
    app.classList.remove('is-desktop-frameless');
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
