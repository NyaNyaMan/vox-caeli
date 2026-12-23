import './styles/main.css';
import './styles/hud.css';
import './styles/external-hud.css';
import './styles/options.css';
import './styles/titlebar.css';

import { AudioSourceManager } from './audio/AudioSourceManager';
import { BrowserLocalAudioProvider } from './audio/BrowserLocalAudioProvider';
import { SystemAudioProvider } from './audio/SystemAudioProvider';
import {
  checkForUpdates,
  fetchSyncedLyrics,
  getAppVersion,
  getFullscreenState,
  getSmtcState,
  isTauriRuntime,
  listAudioProcesses,
  loadDesktopState,
  notifyFrontendReady,
  openReleaseUrl,
  pickAudioFilesDialog,
  pickAudioFolderDialog,
  saveDesktopLibrary,
  saveDesktopTuning,
  scanAudioPaths,
  setFullscreenState,
  setSmtcPreferredProcess,
  smtcNextTrack,
  smtcPrevTrack,
  smtcSeek,
  smtcTogglePlayPause,
  subscribeNativeDragDrop,
  subscribeSmtcState,
  subscribeWindowSleep,
  toggleFullscreenState,
  type AudioProcessInfo,
  type SmtcState,
} from './desktop/tauriBridge';
import { HudController } from './hud/HudController';
import { StratoWaveScene } from './scene/StratoWaveScene';
import { sanitizeTuningPayload, saveStoredTuning } from './tuning/presets';
import type { VisualTuningParams } from './types/tuning';
import { CursorAutoHideController } from './ui/cursorAutoHide';
import { DiagnosticsOverlay } from './ui/DiagnosticsOverlay';
import { ExternalHudController } from './ui/ExternalHudController';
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
  const systemProvider = new SystemAudioProvider();
  const audioManager = new AudioSourceManager();
  await audioManager.setProvider(localProvider);

  const uiSound = new UiSoundEngine();

  let scene: StratoWaveScene | null = null;
  let hudRef: HudController | null = null;
  let externalHudRef: ExternalHudController | null = null;
  let optionsRef: OptionsMenu | null = null;
  let windowTitleBar: WindowTitleBar | null = null;
  let cachedProcesses: AudioProcessInfo[] = [];
  let appliedSourceKey = 'local|';
  let sourceSyncChain: Promise<void> = Promise.resolve();
  let isExternalMode = false;
  let lastSmtcLyricKey = '';
  let lastSmtcMeta: {
    title: string;
    artist: string;
    album: string;
    durationMs: number;
  } | null = null;
  let lyricReqToken = 0;

  const refreshProcesses = async (): Promise<AudioProcessInfo[]> => {
    if (!inTauri) return [];
    const list = await listAudioProcesses();
    cachedProcesses = list;
    optionsRef?.setAudioProcesses(list);
    return list;
  };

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
    onRefreshAudioProcesses: inTauri ? refreshProcesses : undefined,
    onCheckForUpdates: checkForUpdates,
    onOpenReleaseUrl: openReleaseUrl,
    onSelectLyricCandidate: (candidateId) => {
      if (!lastSmtcMeta || !lastSmtcMeta.title.trim()) return;
      const meta = lastSmtcMeta;
      const gen = externalHud.getTrackGen();
      const token = ++lyricReqToken;
      void fetchSyncedLyrics(
        meta.title,
        meta.artist,
        meta.album,
        meta.durationMs,
        candidateId,
        true
      ).then((payload) => {
        if (token !== lyricReqToken || gen !== externalHud.getTrackGen()) return;
        externalHud.setLyricsPayload(payload, gen);
        optionsMenu.setLyricCandidates(payload.candidates, payload.selectedId);
      });
    },
    onRefreshLyrics: () => {
      if (!lastSmtcMeta || !lastSmtcMeta.title.trim()) return;
      const meta = lastSmtcMeta;
      const gen = externalHud.getTrackGen();
      const token = ++lyricReqToken;
      void fetchSyncedLyrics(
        meta.title,
        meta.artist,
        meta.album,
        meta.durationMs,
        null,
        true
      ).then((payload) => {
        if (token !== lyricReqToken || gen !== externalHud.getTrackGen()) return;
        externalHud.setLyricsPayload(payload, gen);
        optionsMenu.setLyricCandidates(payload.candidates, payload.selectedId);
      });
    },
  });
  optionsRef = optionsMenu;

  let currentParams: VisualTuningParams = optionsMenu.getParams();
  uiSound.setEnabled(currentParams.uiSoundEnabled);
  systemProvider.setLatencyMs(currentParams.externalLatencyMs);
  systemProvider.setInputGain(currentParams.externalInputGain);

  const externalHud = new ExternalHudController(app, currentParams.cameraMode, {
    onCycleCameraMode: (dir) => {
      const mode = optionsMenu.cycleCameraMode(dir);
      hudRef?.setCameraMode(mode);
      externalHud.setCameraMode(mode);
    },
    onSeek: (targetMs) => smtcSeek(targetMs),
    playTabSound: () => uiSound.playTab(),
    playAdjustSound: () => uiSound.playAdjust(),
  });
  externalHud.setLyricSettings(
    currentParams.externalLyricStyle,
    currentParams.lyricShowTranslation,
    currentParams.lyricOffsetMs
  );
  externalHudRef = externalHud;

  const smtcControls = {
    onTogglePlay: () => {
      void smtcTogglePlayPause();
    },
    onPrevTrack: () => {
      void smtcPrevTrack();
    },
    onNextTrack: () => {
      void smtcNextTrack();
    },
    onCalibrateSeek: (deltaMs: number) => {
      if (externalHud.calibrateByMs(deltaMs)) {
        uiSound.playAdjust();
      }
    },
  };

  const handleSmtcUpdate = (state: SmtcState): void => {
    externalHud.updateSmtc(state);
    const key = state.hasSession
      ? `${state.sourceApp}|${state.title.trim()}|${state.artist.trim()}|${state.album.trim()}`
      : '';
    if (key === lastSmtcLyricKey) return;
    lastSmtcLyricKey = key;
    lastSmtcMeta =
      state.hasSession && state.title.trim()
        ? {
            title: state.title,
            artist: state.artist,
            album: state.album,
            durationMs: state.durationMs,
          }
        : null;
    const gen = externalHud.getTrackGen();
    const token = ++lyricReqToken;
    externalHud.setLyricsPayload(
      {
        lines: [],
        source: '',
        durationMs: 0,
        coverDataUrl: null,
        selectedId: null,
        candidates: [],
        matchedArtists: [],
      },
      gen
    );
    optionsMenu.setLyricCandidates([], null);
    if (!key || !state.title.trim()) return;
    void fetchSyncedLyrics(
      state.title,
      state.artist,
      state.album,
      state.durationMs,
      null,
      false
    ).then((payload) => {
      if (token !== lyricReqToken || gen !== externalHud.getTrackGen()) return;
      externalHud.setLyricsPayload(payload, gen);
      optionsMenu.setLyricCandidates(payload.candidates, payload.selectedId);
    });
  };

  const syncAudioInputSource = (force = false): void => {
    systemProvider.setLatencyMs(currentParams.externalLatencyMs);
    systemProvider.setInputGain(currentParams.externalInputGain);
    const mode = inTauri ? currentParams.audioInputSource : 'local';
    const targetName = mode === 'process' ? currentParams.externalProcessName : '';
    const nextKey = `${mode}|${targetName.toLowerCase()}`;
    if (!force && nextKey === appliedSourceKey) {
      return;
    }
    appliedSourceKey = nextKey;

    sourceSyncChain = sourceSyncChain
      .then(async () => {
        if (mode === 'local') {
          isExternalMode = false;
          await setSmtcPreferredProcess(null);
          await audioManager.setProvider(localProvider);
          hudRef?.setExternalMode(false);
          hudRef?.setExternalSourceDisplay(null);
          externalHud.setActive(false);
          return;
        }

        // Pause local <audio> cleanly before starting external capture
        await localProvider.pause();
        isExternalMode = true;
        hudRef?.setExternalMode(true, smtcControls);

        if (mode === 'system') {
          await setSmtcPreferredProcess(null);
          systemProvider.configure('system', null);
          await audioManager.setProvider(systemProvider);
          hudRef?.setExternalSourceDisplay('EXTERNAL AUDIO');
          externalHud.setActive(true, 'SYSTEM AUDIO');
          return;
        }

        // Process loopback mode
        let list = cachedProcesses;
        if (list.length === 0) {
          list = await refreshProcesses();
        }
        const matched =
          list.find((p) => p.name.toLowerCase() === targetName.toLowerCase()) ??
          list[0] ??
          null;
        await setSmtcPreferredProcess(matched ? matched.name : targetName || null);
        systemProvider.configure('process', matched);
        // Force reactivation when switching target PID even if already on systemProvider
        if (audioManager.getProvider() === systemProvider) {
          await systemProvider.deactivate();
          await systemProvider.activate();
        } else {
          await audioManager.setProvider(systemProvider);
        }
        const label = matched ? matched.displayName : 'EXTERNAL AUDIO';
        hudRef?.setExternalSourceDisplay(label);
        externalHud.setActive(true, label);
      })
      .catch((err) => {
        if (import.meta.env.DEV) {
          console.warn('[VOX CAELI] Failed to switch audio source:', err);
        }
      });
  };

  try {
    scene = new StratoWaveScene(app, currentParams);
  } catch (error) {
    showWebglFallback(app, error);
  }

  const diagnostics = new DiagnosticsOverlay(app);
  const handleDiagKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'F9' || event.repeat) return;
    event.preventDefault();
    const visible = diagnostics.toggle();
    scene?.setDiagnosticsEnabled(visible);
  };
  window.addEventListener('keydown', handleDiagKeyDown);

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

  const cursorAutoHide = new CursorAutoHideController();
  cursorAutoHide.setOptionsOpen(optionsMenu.isVisible());

  const hud = new HudController(app, localProvider, {
    onToggleTuning: () => optionsMenu.toggle(),
    onCycleCameraMode: (dir) => {
      const mode = optionsMenu.cycleCameraMode(dir);
      hud.setCameraMode(mode);
      externalHud.setCameraMode(mode);
    },
    onVisibilityChange: (visible) => {
      externalHudRef?.setHudVisible(visible);
      cursorAutoHide.setHudHidden(!visible);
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
      if (isExternalMode) {
        uiSound.playConfirm();
        void smtcTogglePlayPause();
      } else {
        hud.confirmTrackCursor();
      }
    },
    onToggleHud: () => {
      uiSound.playBack();
      hud.toggleHudVisibility();
    },
    onCycleLoop: () => {
      if (isExternalMode) return;
      uiSound.playAdjust();
      localProvider.cycleLoopMode();
    },
    onToggleShuffle: () => {
      if (isExternalMode) return;
      uiSound.playAdjust();
      localProvider.toggleShuffle();
    },
    onTrackStep: (dir) => {
      if (isExternalMode) return;
      hud.moveTrackCursor(dir);
    },
    onHorizontalStep: (dir) => {
      if (!isExternalMode) return;
      uiSound.playHover();
      if (dir < 0) {
        void smtcPrevTrack();
      } else {
        void smtcNextTrack();
      }
    },
    onAnalogSeek: (deltaSec) => {
      if (isExternalMode) {
        externalHud.calibrateByMs(deltaSec * 1000);
        return;
      }
      hud.seekBy(deltaSec);
    },
    onCycleCameraMode: (dir) => {
      uiSound.playTab();
      const mode = optionsMenu.cycleCameraMode(dir);
      hud.setCameraMode(mode);
      externalHud.setCameraMode(mode);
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
    externalHud.setCameraMode(currentParams.cameraMode);
    externalHud.setLyricSettings(
      currentParams.externalLyricStyle,
      currentParams.lyricShowTranslation,
      currentParams.lyricOffsetMs
    );
    uiSound.setEnabled(currentParams.uiSoundEnabled);
    gamepadManager.setIconMode(currentParams.inputIconMode);
    syncAudioInputSource(false);
    scheduleTuningSave();
  });

  optionsMenu.onVisibilityChange((open) => {
    hud.setTuningPanelOpen(open);
    externalHud.setOptionsOpen(open);
    windowTitleBar?.setOptionsOpen(open);
    cursorAutoHide.setOptionsOpen(open);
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
  let unlistenSmtc: (() => void) | null = null;
  if (inTauri) {
    // Strictly local IPC read (package_info().version) — zero network request on startup
    void getAppVersion().then((ver) => {
      optionsMenu.setAppVersion(ver);
    });
    unlistenSmtc = await subscribeSmtcState(handleSmtcUpdate);
    void getSmtcState().then((initialSmtc) => {
      if (initialSmtc) {
        handleSmtcUpdate(initialSmtc);
      }
    });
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

    if (currentParams.audioInputSource !== 'local') {
      syncAudioInputSource(true);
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
    lastTimeMs = 0;
    lastRenderMs = 0;
    diagnostics.onSleep();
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

    const dt = Math.min(Math.max((nowMs - lastTimeMs) / 1000, 0), 0.033);
    lastTimeMs = nowMs;
    lastRenderMs = nowMs;
    elapsedTime += dt;

    gamepadManager.update(nowMs, dt);

    const frame = audioManager.update(
      dt,
      currentParams.spectrumSensitivity,
      currentParams.spectrumReleaseDamping
    );
    externalHud.updateFrame(
      dt,
      frame.isPlaying,
      Math.max(frame.energy, frame.peak),
      frame.choirSwell,
      Math.max(frame.energy, frame.lowMidRms)
    );
    scene?.render(dt, elapsedTime, frame, currentParams);
    if (scene) {
      externalHud.updateCameraPerspective(dt, scene.getCamera());
      if (diagnostics.isVisible()) {
        const snap = scene.getDiagnosticsSnapshot();
        diagnostics.recordFrame(nowMs, {
          drawCalls: snap.drawCalls,
          geometries: snap.geometries,
          textures: snap.textures,
          width: snap.width,
          height: snap.height,
          pixelRatio: snap.pixelRatio,
          lensFlareMode: currentParams.lensFlareMode,
          lyricStyle: currentParams.externalLyricStyle,
          audioSource: currentParams.audioInputSource,
          density: currentParams.density,
          fpsCap: currentParams.fpsCap,
        });
      }
    }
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
      scene?.onResumeFromSleep();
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
    window.removeEventListener('keydown', handleDiagKeyDown);
    window.removeEventListener('beforeunload', cleanup);
    document.removeEventListener('fullscreenchange', handleFullscreenChange);
    unsubscribeLibTrack();
    unsubscribeLibState();
    unlistenDragDrop?.();
    unlistenSmtc?.();
    unlistenSleep();
    cursorAutoHide.dispose();
    diagnostics.dispose();
    gamepadManager.dispose();
    windowTitleBar?.dispose();
    windowTitleBar = null;
    app.classList.remove('is-desktop-frameless');
    externalHud.dispose();
    hud.dispose();
    optionsMenu.dispose();
    uiSound.dispose();
    if (scene) {
      scene.dispose();
      scene = null;
    }
    audioManager.dispose();
    systemProvider.dispose();
    localProvider.dispose();
  };

  window.addEventListener('beforeunload', cleanup);
}

void bootstrap();
