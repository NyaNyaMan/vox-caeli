import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core';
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

export interface AudioProcessInfo {
  pid: number;
  name: string;
  displayName: string;
  isActive: boolean;
}

export interface SmtcState {
  hasSession: boolean;
  title: string;
  artist: string;
  album: string;
  sourceApp: string;
  playbackStatus: 'Playing' | 'Paused' | 'Stopped' | 'Idle' | string;
  hasTimeline: boolean;
  canSeek: boolean;
  positionMs: number;
  durationMs: number;
  lastUpdatedMs: number;
  coverDataUrl: string | null;
}

export interface LyricLine {
  timeMs: number;
  text: string;
  translation: string | null;
}

export interface LyricsCandidate {
  id: number;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  source: string;
}

export interface LyricsPayload {
  lines: LyricLine[];
  source: string;
  durationMs: number;
  coverDataUrl: string | null;
  selectedId: number | null;
  candidates: LyricsCandidate[];
  matchedArtists: string[];
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  releaseUrl: string;
  status: 'up-to-date' | 'update-available' | 'no-release' | 'error';
}

const OFFICIAL_REPO_URL = 'https://github.com/NyaNyaMan/vox-caeli';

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

export async function listAudioProcesses(): Promise<AudioProcessInfo[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<AudioProcessInfo[]>('list_audio_processes');
  } catch {
    return [];
  }
}

export async function startExternalAudioCapture(
  mode: 'system' | 'process',
  pid: number | null,
  onPacket: (buffer: ArrayBuffer) => void
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('External audio capture requires the desktop runtime.');
  }
  const channel = new Channel<ArrayBuffer>();
  channel.onmessage = onPacket;
  await invoke('start_audio_capture', {
    mode,
    pid: pid ?? null,
    channel,
  });
}

export async function stopExternalAudioCapture(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('stop_audio_capture');
  } catch {
    // Ignore stop errors during teardown
  }
}

export async function getSmtcState(): Promise<SmtcState | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<SmtcState>('get_smtc_state');
  } catch {
    return null;
  }
}

export async function setSmtcPreferredProcess(processName: string | null): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke('set_smtc_preferred_process', { processName });
  } catch {
    // Ignore SMTC preference update errors
  }
}

export async function subscribeSmtcState(
  onChange: (state: SmtcState) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  try {
    return await listen<SmtcState>('vox-smtc-update', (event) => {
      if (event.payload) {
        onChange(event.payload);
      }
    });
  } catch {
    return () => {};
  }
}

export async function smtcTogglePlayPause(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>('smtc_toggle_play_pause');
  } catch {
    return false;
  }
}

export async function smtcNextTrack(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>('smtc_next_track');
  } catch {
    return false;
  }
}

export async function smtcPrevTrack(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>('smtc_prev_track');
  } catch {
    return false;
  }
}

export async function smtcSeek(positionMs: number): Promise<boolean> {
  if (!isTauriRuntime() || !Number.isFinite(positionMs)) return false;
  try {
    return await invoke<boolean>('smtc_seek', {
      positionMs: Math.max(0, Math.round(positionMs)),
    });
  } catch {
    return false;
  }
}

export async function getAppVersion(): Promise<string> {
  if (!isTauriRuntime()) return '1.0.0';
  try {
    const ver = await invoke<string>('get_app_version');
    return typeof ver === 'string' && ver.trim().length > 0 ? ver.trim() : '1.0.0';
  } catch {
    return '1.0.0';
  }
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  const fallback: UpdateCheckResult = {
    currentVersion: '1.0.0',
    latestVersion: null,
    hasUpdate: false,
    releaseUrl: `${OFFICIAL_REPO_URL}/releases/latest`,
    status: 'error',
  };
  if (!isTauriRuntime()) return fallback;
  try {
    const res = await invoke<UpdateCheckResult>('check_for_updates');
    if (!res || typeof res !== 'object') return fallback;
    return {
      currentVersion:
        typeof res.currentVersion === 'string' && res.currentVersion.trim()
          ? res.currentVersion.trim()
          : '1.0.0',
      latestVersion:
        typeof res.latestVersion === 'string' && res.latestVersion.trim()
          ? res.latestVersion.trim()
          : null,
      hasUpdate: Boolean(res.hasUpdate),
      releaseUrl:
        typeof res.releaseUrl === 'string' && res.releaseUrl.trim()
          ? res.releaseUrl.trim()
          : `${OFFICIAL_REPO_URL}/releases/latest`,
      status:
        res.status === 'up-to-date' ||
        res.status === 'update-available' ||
        res.status === 'no-release' ||
        res.status === 'error'
          ? res.status
          : 'error',
    };
  } catch {
    return fallback;
  }
}

export async function openReleaseUrl(url: string): Promise<boolean> {
  const clean = url.trim();
  const allowed = clean === OFFICIAL_REPO_URL || clean.startsWith(`${OFFICIAL_REPO_URL}/`);
  if (!allowed) return false;
  if (!isTauriRuntime()) {
    try {
      window.open(clean, '_blank', 'noopener,noreferrer');
      return true;
    } catch {
      return false;
    }
  }
  try {
    await invoke('open_release_url', { url: clean });
    return true;
  } catch {
    return false;
  }
}

export async function fetchSyncedLyrics(
  title: string,
  artist: string,
  album: string,
  durationMs: number,
  preferredId: number | null = null,
  forceRefresh = false
): Promise<LyricsPayload> {
  if (!isTauriRuntime() || !title.trim()) {
    return {
      lines: [],
      source: '',
      durationMs: 0,
      coverDataUrl: null,
      selectedId: null,
      candidates: [],
      matchedArtists: [],
    };
  }
  try {
    const res = await invoke<LyricsPayload>('fetch_synced_lyrics', {
      title,
      artist,
      album,
      durationMs: Math.max(0, Math.round(durationMs)),
      preferredId,
      forceRefresh,
    });
    return {
      lines: Array.isArray(res?.lines) ? res.lines : [],
      source: typeof res?.source === 'string' ? res.source : '',
      durationMs:
        typeof res?.durationMs === 'number' && Number.isFinite(res.durationMs)
          ? res.durationMs
          : 0,
      coverDataUrl:
        typeof res?.coverDataUrl === 'string' && res.coverDataUrl.length > 0
          ? res.coverDataUrl
          : null,
      selectedId: typeof res?.selectedId === 'number' ? res.selectedId : null,
      candidates: Array.isArray(res?.candidates) ? res.candidates : [],
      matchedArtists: Array.isArray(res?.matchedArtists) ? res.matchedArtists : [],
    };
  } catch {
    return {
      lines: [],
      source: '',
      durationMs: 0,
      coverDataUrl: null,
      selectedId: null,
      candidates: [],
      matchedArtists: [],
    };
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
