use std::collections::HashSet;
use std::path::{Path, PathBuf};

use lofty::prelude::{Accessor, AudioFile, TaggedFileExt};
use serde::Serialize;
use tauri::{AppHandle, Manager};
use walkdir::WalkDir;

const SUPPORTED_EXTENSIONS: &[&str] = &["mp3", "flac", "wav", "m4a", "aac", "ogg"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedTrack {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_sec: f64,
}

fn is_supported_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| SUPPORTED_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn parse_filename_fallback(path: &Path) -> (String, String) {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Untitled Track");

    if let Some((artist, title)) = stem.split_once(" - ") {
        let a = artist.trim();
        let t = title.trim();
        if !a.is_empty() && !t.is_empty() {
            return (t.to_string(), a.to_string());
        }
    }
    (stem.to_string(), "LOCAL AUDIO".to_string())
}

fn read_track_metadata(path: &Path) -> ScannedTrack {
    let (fallback_title, fallback_artist) = parse_filename_fallback(path);
    let mut title = fallback_title;
    let mut artist = fallback_artist;
    let mut album = "Local Library".to_string();
    let mut duration_sec = 0.0;

    if let Ok(tagged) = lofty::read_from_path(path) {
        let dur = tagged.properties().duration().as_secs_f64();
        if dur.is_finite() && dur > 0.0 {
            duration_sec = dur;
        }
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(t) = tag.title() {
                let s = t.trim();
                if !s.is_empty() {
                    title = s.to_string();
                }
            }
            if let Some(a) = tag.artist() {
                let s = a.trim();
                if !s.is_empty() {
                    artist = s.to_string();
                }
            }
            if let Some(al) = tag.album() {
                let s = al.trim();
                if !s.is_empty() {
                    album = s.to_string();
                }
            }
        }
    }

    let path_str = path.to_string_lossy().to_string();
    ScannedTrack {
        path: path_str,
        title,
        artist,
        album,
        duration_sec,
    }
}

pub fn scan_paths(paths: &[String], app: &AppHandle) -> Vec<ScannedTrack> {
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut files: Vec<PathBuf> = Vec::new();

    for raw in paths {
        let candidate = PathBuf::from(raw);
        if !candidate.exists() {
            continue;
        }
        if candidate.is_file() {
            if is_supported_audio(&candidate) {
                let key = std::fs::canonicalize(&candidate).unwrap_or_else(|_| candidate.clone());
                if seen.insert(key) {
                    files.push(candidate);
                }
            }
        } else if candidate.is_dir() {
            let mut dir_files: Vec<PathBuf> = Vec::new();
            for entry in WalkDir::new(&candidate)
                .follow_links(false)
                .into_iter()
                .filter_map(Result::ok)
            {
                let p = entry.path();
                if p.is_file() && is_supported_audio(p) {
                    dir_files.push(p.to_path_buf());
                }
            }
            dir_files.sort_by(|a, b| {
                a.to_string_lossy()
                    .to_ascii_lowercase()
                    .cmp(&b.to_string_lossy().to_ascii_lowercase())
            });
            for file in dir_files {
                let key = std::fs::canonicalize(&file).unwrap_or_else(|_| file.clone());
                if seen.insert(key) {
                    files.push(file);
                }
            }
        }
    }

    let scope = app.asset_protocol_scope();
    files
        .into_iter()
        .map(|file| {
            let _ = scope.allow_file(&file);
            read_track_metadata(&file)
        })
        .collect()
}
