use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const WINDOW_STATE_FILE: &str = "window-state.json";
const APP_STATE_FILE: &str = "vox-caeli-state.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub width: u32,
    pub height: u32,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub maximized: bool,
    pub fullscreen: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: 1280,
            height: 760,
            x: None,
            y: None,
            maximized: false,
            fullscreen: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedLibrary {
    pub track_paths: Vec<String>,
    pub track_index: usize,
    pub volume: f64,
    pub loop_mode: String,
    pub shuffle: bool,
}

impl Default for PersistedLibrary {
    fn default() -> Self {
        Self {
            track_paths: Vec::new(),
            track_index: 0,
            volume: 0.8,
            loop_mode: "all".to_string(),
            shuffle: false,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedAppState {
    pub tuning: Option<serde_json::Value>,
    #[serde(default)]
    pub library: PersistedLibrary,
}

fn config_file_path(app: &AppHandle, file_name: &str) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join(file_name))
}

fn read_json_or_default<T>(app: &AppHandle, file_name: &str) -> T
where
    T: for<'de> Deserialize<'de> + Default,
{
    let Some(path) = config_file_path(app, file_name) else {
        return T::default();
    };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_json<T: Serialize>(app: &AppHandle, file_name: &str, value: &T) {
    let Some(path) = config_file_path(app, file_name) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(value) {
        let _ = std::fs::write(path, json);
    }
}

pub fn load_window_state(app: &AppHandle) -> WindowState {
    read_json_or_default(app, WINDOW_STATE_FILE)
}

pub fn save_window_state(app: &AppHandle, state: &WindowState) {
    write_json(app, WINDOW_STATE_FILE, state);
}

pub fn load_app_state(app: &AppHandle) -> PersistedAppState {
    read_json_or_default(app, APP_STATE_FILE)
}

pub fn save_app_state(app: &AppHandle, state: &PersistedAppState) {
    write_json(app, APP_STATE_FILE, state);
}
