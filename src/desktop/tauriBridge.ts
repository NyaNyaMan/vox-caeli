import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open } from '@tauri-apps/plugin-dialog';
import type { LoopMode } from '../types/audio';
import type { VisualTuningParams } from '../types/tuning';

export interface ScannedTrack {
  path: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
}

export interface PersistedLibraryState {
  trackPaths: string[];
  trackIndex: number;
  volume: number;
  loopMode: LoopMode;
  shuffle: boolean;
}

export interface LoadedDesktopState {
  tuning: unknown;
  library: PersistedLibraryState;
  tracks: ScannedTrack[];
  fullscreen: boolean;
}

export interface WindowChromeState {
  maximized: boolean;
  fullscreen: boolean;
  alwaysOnTop: boolean;
}

const AUDIO_EXTENSIONS = ['mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg'];

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function toStreamableUri(filePath: string): string {
  if (!isTauriRuntime()) {
    return filePath;
  }
  return convertFileSrc(filePath);
}

export async function notifyFrontendReady(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('show_main_window');
  } catch {
    // 忽略窗口显示异常
  }
}

export async function scanAudioPaths(paths: string[]): Promise<ScannedTrack[]> {
  if (!isTauriRuntime() || paths.length === 0) return [];
  try {
    return await invoke<ScannedTrack[]>('scan_audio_paths', { paths });
  } catch {
    return [];
  }
}

export async function pickAudioFilesDialog(): Promise<ScannedTrack[]> {
  if (!isTauriRuntime()) return [];
  const selected = await open({
    multiple: true,
    directory: false,
    filters: [{ name: 'Audio Files', extensions: AUDIO_EXTENSIONS }],
  });
  if (!selected) return [];
  const paths = Array.isArray(selected) ? selected : [selected];
  return scanAudioPaths(paths);
}

export async function pickAudioFolderDialog(): Promise<ScannedTrack[]> {
  if (!isTauriRuntime()) return [];
  const selected = await open({
    multiple: false,
    directory: true,
  });
  if (!selected || Array.isArray(selected)) return [];
  return scanAudioPaths([selected]);
}

export async function loadDesktopState(): Promise<LoadedDesktopState | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<LoadedDesktopState>('load_app_state');
  } catch {
    return null;
  }
}

export async function saveDesktopTuning(
  presetName: string,
  params: VisualTuningParams
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('save_tuning_state', {
      tuning: {
        version: 11,
        presetName,
        params,
      },
    });
  } catch {
    // 忽略写入异常
  }
}

export async function saveDesktopLibrary(library: PersistedLibraryState): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('save_library_state', { library });
  } catch {
    // 忽略写入异常
  }
}

export async function getFullscreenState(): Promise<boolean> {
  if (isTauriRuntime()) {
    try {
      return await invoke<boolean>('get_fullscreen_state');
    } catch {
      return false;
    }
  }
  return Boolean(document.fullscreenElement);
}

export async function setFullscreenState(fullscreen: boolean): Promise<boolean> {
  if (isTauriRuntime()) {
    try {
      return await invoke<boolean>('set_fullscreen_state', { fullscreen });
    } catch {
      return false;
    }
  }
  try {
    if (fullscreen && !document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    } else if (!fullscreen && document.fullscreenElement) {
      await document.exitFullscreen();
    }
    return Boolean(document.fullscreenElement);
  } catch {
    return Boolean(document.fullscreenElement);
  }
}

export async function toggleFullscreenState(): Promise<boolean> {
  const current = await getFullscreenState();
  return setFullscreenState(!current);
}

export async function getWindowChromeState(): Promise<WindowChromeState> {
  if (!isTauriRuntime()) {
    return {
      maximized: false,
      fullscreen: Boolean(document.fullscreenElement),
      alwaysOnTop: false,
    };
  }
  const win = getCurrentWindow();
  const [maximized, fullscreen, alwaysOnTop] = await Promise.all([
    win.isMaximized().catch(() => false),
    win.isFullscreen().catch(() => false),
    win.isAlwaysOnTop().catch(() => false),
  ]);
  return { maximized, fullscreen, alwaysOnTop };
}

export async function minimizeDesktopWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().minimize();
  } catch {
    // 忽略窗口最小化异常
  }
}

export async function toggleMaximizeDesktopWindow(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const win = getCurrentWindow();
    await win.toggleMaximize();
    return await win.isMaximized().catch(() => false);
  } catch {
    return false;
  }
}

export async function closeDesktopWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().close();
  } catch {
    // 忽略窗口关闭异常
  }
}

export async function setAlwaysOnTopDesktopWindow(pinned: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const win = getCurrentWindow();
    await win.setAlwaysOnTop(pinned);
    return await win.isAlwaysOnTop().catch(() => pinned);
  } catch {
    return false;
  }
}

export async function subscribeWindowChromeState(
  onChange: (state: { maximized: boolean; fullscreen: boolean }) => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }

  let disposed = false;
  const win = getCurrentWindow();

  const refresh = async (): Promise<void> => {
    if (disposed) return;
    const [maximized, fullscreen] = await Promise.all([
      win.isMaximized().catch(() => false),
      win.isFullscreen().catch(() => false),
    ]);
    if (!disposed) {
      onChange({ maximized, fullscreen });
    }
  };

  let unlistenEvent: (() => void) | null = null;
  let unlistenResize: (() => void) | null = null;

  try {
    unlistenEvent = await listen<{ maximized?: boolean; fullscreen?: boolean }>(
      'vox-window-chrome-state',
      (event) => {
        if (disposed) return;
        const payload = event.payload;
        onChange({
          maximized: Boolean(payload?.maximized),
          fullscreen: Boolean(payload?.fullscreen),
        });
      }
    );
  } catch {
    unlistenEvent = null;
  }

  try {
    unlistenResize = await win.onResized(() => {
      void refresh();
    });
  } catch {
    unlistenResize = null;
  }

  void refresh();

  return () => {
    disposed = true;
    unlistenEvent?.();
    unlistenResize?.();
  };
}

export async function subscribeNativeDragDrop(callbacks: {
  onEnter: () => void;
  onLeave: () => void;
  onDrop: (paths: string[]) => void;
}): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  try {
    const webview = getCurrentWebview();
    return await webview.onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === 'enter' || payload.type === 'over') {
        callbacks.onEnter();
      } else if (payload.type === 'leave') {
        callbacks.onLeave();
      } else if (payload.type === 'drop') {
        callbacks.onLeave();
        if (payload.paths && payload.paths.length > 0) {
          callbacks.onDrop(payload.paths);
        }
      }
    });
  } catch {
    return () => {};
  }
}

export async function subscribeWindowSleep(
  onChange: (sleeping: boolean) => void
): Promise<() => void> {
  let tauriSleeping = false;

  const emit = (): void => {
    onChange(tauriSleeping || document.hidden);
  };

  const handleVisibility = (): void => {
    emit();
  };
  document.addEventListener('visibilitychange', handleVisibility);

  let unlistenTauri: (() => void) | null = null;
  if (isTauriRuntime()) {
    try {
      unlistenTauri = await listen<boolean>('vox-window-sleep', (event) => {
        tauriSleeping = Boolean(event.payload);
        emit();
      });
    } catch {
      unlistenTauri = null;
    }
  }

  emit();

  return () => {
    document.removeEventListener('visibilitychange', handleVisibility);
    unlistenTauri?.();
  };
}
