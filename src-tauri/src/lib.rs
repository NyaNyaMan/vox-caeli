mod audio_capture;
mod library;
mod lyrics;
mod smtc;
mod storage;
mod updater;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use audio_capture::{AudioCaptureManager, AudioProcessInfo};
use library::{scan_paths, ScannedTrack};
use lyrics::LyricsPayload;
use serde::Serialize;
use smtc::{SmtcAction, SmtcManager, SmtcState};
use storage::{
    load_app_state as read_app_state, load_window_state, save_app_state, save_window_state,
    PersistedAppState, PersistedLibrary, WindowState,
};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WindowEvent};
use updater::UpdateCheckResult;

struct RuntimeState {
    window_state: Mutex<WindowState>,
    app_state: Mutex<PersistedAppState>,
    window_shown: Arc<AtomicBool>,
    sleeping: AtomicBool,
    audio_capture: AudioCaptureManager,
    smtc: SmtcManager,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LoadedAppPayload {
    tuning: Option<serde_json::Value>,
    library: PersistedLibrary,
    tracks: Vec<ScannedTrack>,
    fullscreen: bool,
}

fn is_position_on_any_monitor(
    app: &AppHandle,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) -> bool {
    let Ok(monitors) = app.available_monitors() else {
        return true;
    };
    if monitors.is_empty() {
        return true;
    }
    let center_x = x + (width as i32) / 2;
    let center_y = y + (height as i32) / 2;
    monitors.iter().any(|m| {
        let pos = m.position();
        let size = m.size();
        center_x >= pos.x
            && center_x < pos.x + size.width as i32
            && center_y >= pos.y
            && center_y < pos.y + size.height as i32
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowChromePayload {
    maximized: bool,
    fullscreen: bool,
}

#[cfg(target_os = "windows")]
fn apply_windows_dwm_style(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;
    use std::mem::size_of;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            dw_attribute: u32,
            pv_attribute: *const c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWA_BORDER_COLOR: u32 = 34;

    const DWMWCP_DONOTROUND: u32 = 1;
    const DWMWCP_ROUND: u32 = 2;
    const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;

    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let raw_hwnd = hwnd.0;
    let is_edge_to_edge =
        window.is_maximized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false);
    let corner_pref: u32 = if is_edge_to_edge {
        DWMWCP_DONOTROUND
    } else {
        DWMWCP_ROUND
    };
    let dark_mode: i32 = 1;
    let border_color: u32 = DWMWA_COLOR_NONE;

    unsafe {
        let _ = DwmSetWindowAttribute(
            raw_hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &dark_mode as *const i32 as *const c_void,
            size_of::<i32>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            raw_hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner_pref as *const u32 as *const c_void,
            size_of::<u32>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            raw_hwnd,
            DWMWA_BORDER_COLOR,
            &border_color as *const u32 as *const c_void,
            size_of::<u32>() as u32,
        );
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_windows_dwm_style(_window: &tauri::WebviewWindow) {}

fn emit_chrome_state(window: &tauri::WebviewWindow) {
    let payload = WindowChromePayload {
        maximized: window.is_maximized().unwrap_or(false),
        fullscreen: window.is_fullscreen().unwrap_or(false),
    };
    let _ = window.emit("vox-window-chrome-state", payload);
}

fn reveal_main_window(app: &AppHandle, shown_flag: &AtomicBool) {
    if shown_flag.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        apply_windows_dwm_style(&window);
        let _ = window.show();
        let _ = window.set_focus();
        emit_chrome_state(&window);
    }
}

#[tauri::command]
fn show_main_window(app: AppHandle, state: State<'_, RuntimeState>) {
    reveal_main_window(&app, &state.window_shown);
}

#[tauri::command]
fn scan_audio_paths(paths: Vec<String>, app: AppHandle) -> Vec<ScannedTrack> {
    scan_paths(&paths, &app)
}

#[tauri::command]
fn list_audio_processes() -> Vec<AudioProcessInfo> {
    audio_capture::list_audio_processes()
}

#[tauri::command]
fn start_audio_capture(
    mode: String,
    pid: Option<u32>,
    channel: Channel<InvokeResponseBody>,
    state: State<'_, RuntimeState>,
) -> Result<(), String> {
    state.audio_capture.start(&mode, pid, channel)
}

#[tauri::command]
fn stop_audio_capture(state: State<'_, RuntimeState>) -> Result<(), String> {
    state.audio_capture.stop();
    Ok(())
}

#[tauri::command]
fn get_smtc_state(state: State<'_, RuntimeState>) -> SmtcState {
    state.smtc.get_state()
}

#[tauri::command]
fn set_smtc_preferred_process(process_name: Option<String>, state: State<'_, RuntimeState>) {
    state.smtc.set_preferred_process(process_name);
}

#[tauri::command]
fn smtc_toggle_play_pause(state: State<'_, RuntimeState>) -> Result<bool, String> {
    state.smtc.control(SmtcAction::TogglePlayPause)
}

#[tauri::command]
fn smtc_next_track(state: State<'_, RuntimeState>) -> Result<bool, String> {
    state.smtc.control(SmtcAction::Next)
}

#[tauri::command]
fn smtc_prev_track(state: State<'_, RuntimeState>) -> Result<bool, String> {
    state.smtc.control(SmtcAction::Previous)
}

#[tauri::command]
fn smtc_seek(position_ms: u64, state: State<'_, RuntimeState>) -> Result<bool, String> {
    state.smtc.seek(position_ms)
}

#[tauri::command]
fn get_app_version(app: AppHandle) -> String {
    updater::current_app_version(&app)
}

#[tauri::command]
async fn check_for_updates(app: AppHandle) -> UpdateCheckResult {
    updater::check_for_updates(&app).await
}

#[tauri::command]
fn open_release_url(url: String) -> Result<(), String> {
    updater::open_release_url(&url)
}

#[tauri::command]
async fn fetch_synced_lyrics(
    app: AppHandle,
    title: String,
    artist: String,
    album: String,
    duration_ms: u64,
    preferred_id: Option<u64>,
    force_refresh: Option<bool>,
) -> LyricsPayload {
    lyrics::fetch_synced_lyrics(
        &app,
        title,
        artist,
        album,
        duration_ms,
        preferred_id,
        force_refresh.unwrap_or(false),
    )
    .await
}

#[tauri::command]
fn load_app_state(app: AppHandle, state: State<'_, RuntimeState>) -> LoadedAppPayload {
    let snapshot = state
        .app_state
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default();
    let tracks = scan_paths(&snapshot.library.track_paths, &app);
    let fullscreen = app
        .get_webview_window("main")
        .and_then(|w| w.is_fullscreen().ok())
        .unwrap_or_else(|| {
            state
                .window_state
                .lock()
                .map(|g| g.fullscreen)
                .unwrap_or(false)
        });
    LoadedAppPayload {
        tuning: snapshot.tuning,
        library: snapshot.library,
        tracks,
        fullscreen,
    }
}

#[tauri::command]
fn save_tuning_state(tuning: serde_json::Value, app: AppHandle, state: State<'_, RuntimeState>) {
    if let Ok(mut guard) = state.app_state.lock() {
        guard.tuning = Some(tuning);
        save_app_state(&app, &guard);
    }
}

#[tauri::command]
fn save_library_state(library: PersistedLibrary, app: AppHandle, state: State<'_, RuntimeState>) {
    if let Ok(mut guard) = state.app_state.lock() {
        guard.library = library;
        save_app_state(&app, &guard);
    }
}

#[tauri::command]
fn get_fullscreen_state(app: AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|w| w.is_fullscreen().ok())
        .unwrap_or(false)
}

#[tauri::command]
fn set_fullscreen_state(
    fullscreen: bool,
    app: AppHandle,
    state: State<'_, RuntimeState>,
) -> Result<bool, String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    window
        .set_fullscreen(fullscreen)
        .map_err(|e| e.to_string())?;
    apply_windows_dwm_style(&window);
    emit_chrome_state(&window);
    if let Ok(mut ws) = state.window_state.lock() {
        ws.fullscreen = fullscreen;
        save_window_state(&app, &ws);
    }
    Ok(fullscreen)
}

fn update_sleep_flag(window: &tauri::WebviewWindow, runtime: &RuntimeState) {
    let minimized = window.is_minimized().unwrap_or(false);
    let visible = window.is_visible().unwrap_or(true);
    let should_sleep = minimized || !visible;
    let prev = runtime.sleeping.swap(should_sleep, Ordering::SeqCst);
    if prev != should_sleep {
        let _ = window.emit("vox-window-sleep", should_sleep);
    }
}

fn capture_window_geometry(window: &tauri::WebviewWindow, runtime: &RuntimeState) {
    let is_min = window.is_minimized().unwrap_or(false);
    let is_max = window.is_maximized().unwrap_or(false);
    let is_full = window.is_fullscreen().unwrap_or(false);
    if let Ok(mut ws) = runtime.window_state.lock() {
        ws.fullscreen = is_full;
        if !is_min {
            ws.maximized = is_max;
        }
        if !is_min && !is_max && !is_full {
            if let Ok(size) = window.inner_size() {
                if size.width >= 300 && size.height >= 200 {
                    ws.width = size.width;
                    ws.height = size.height;
                }
            }
            if let Ok(pos) = window.outer_position() {
                ws.x = Some(pos.x);
                ws.y = Some(pos.y);
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let ws = load_window_state(&handle);
            let app_state = read_app_state(&handle);
            let shown_flag = Arc::new(AtomicBool::new(false));

            if let Some(window) = app.get_webview_window("main") {
                let target_w = ws.width.max(900);
                let target_h = ws.height.max(560);
                let _ = window.set_size(PhysicalSize::new(target_w, target_h));
                if let (Some(x), Some(y)) = (ws.x, ws.y) {
                    if is_position_on_any_monitor(&handle, x, y, target_w, target_h) {
                        let _ = window.set_position(PhysicalPosition::new(x, y));
                    }
                }
                if ws.fullscreen {
                    let _ = window.set_fullscreen(true);
                } else if ws.maximized {
                    let _ = window.maximize();
                }
                apply_windows_dwm_style(&window);
                emit_chrome_state(&window);

                // 兜底：若前端首帧异常未在 1.5s 内唤醒窗口，自动显示防卡死隐藏态
                let fallback_handle = handle.clone();
                let fallback_flag = shown_flag.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(1500));
                    reveal_main_window(&fallback_handle, &fallback_flag);
                });
            }

            let smtc_manager = SmtcManager::new();
            smtc_manager.start(handle.clone());

            app.manage(RuntimeState {
                window_state: Mutex::new(ws),
                app_state: Mutex::new(app_state),
                window_shown: shown_flag,
                sleeping: AtomicBool::new(false),
                audio_capture: AudioCaptureManager::new(),
                smtc: smtc_manager,
            });

            if let Some(window) = app.get_webview_window("main") {
                let win_handle = window.clone();
                let app_handle = handle.clone();
                window.on_window_event(move |event| {
                    let runtime = app_handle.state::<RuntimeState>();
                    match event {
                        WindowEvent::Resized(_) => {
                            capture_window_geometry(&win_handle, &runtime);
                            apply_windows_dwm_style(&win_handle);
                            emit_chrome_state(&win_handle);
                            update_sleep_flag(&win_handle, &runtime);
                        }
                        WindowEvent::Moved(_) => {
                            capture_window_geometry(&win_handle, &runtime);
                            update_sleep_flag(&win_handle, &runtime);
                        }
                        WindowEvent::Focused(_) => {
                            update_sleep_flag(&win_handle, &runtime);
                        }
                        WindowEvent::CloseRequested { .. } => {
                            runtime.audio_capture.stop();
                            runtime.smtc.stop();
                            capture_window_geometry(&win_handle, &runtime);
                            if let Ok(ws) = runtime.window_state.lock() {
                                save_window_state(&app_handle, &ws);
                            }
                        }
                        _ => {}
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            show_main_window,
            scan_audio_paths,
            list_audio_processes,
            start_audio_capture,
            stop_audio_capture,
            get_smtc_state,
            set_smtc_preferred_process,
            smtc_toggle_play_pause,
            smtc_next_track,
            smtc_prev_track,
            smtc_seek,
            get_app_version,
            check_for_updates,
            open_release_url,
            fetch_synced_lyrics,
            load_app_state,
            save_tuning_state,
            save_library_state,
            get_fullscreen_state,
            set_fullscreen_state,
        ])
        .run(tauri::generate_context!())
        .expect("error while running VOX CAELI");
}
