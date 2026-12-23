use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

use serde::Serialize;
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SmtcState {
    pub has_session: bool,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub source_app: String,
    /// "Playing" | "Paused" | "Stopped" | "Idle"
    pub playback_status: String,
    pub has_timeline: bool,
    pub can_seek: bool,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub last_updated_ms: u64,
    pub cover_data_url: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub enum SmtcAction {
    TogglePlayPause,
    Next,
    Previous,
}

pub struct SmtcManager {
    preferred_process: Arc<Mutex<Option<String>>>,
    latest_state: Arc<Mutex<SmtcState>>,
    stop_flag: Arc<AtomicBool>,
    force_refresh: Arc<AtomicBool>,
    join: Mutex<Option<JoinHandle<()>>>,
}

impl SmtcManager {
    pub fn new() -> Self {
        Self {
            preferred_process: Arc::new(Mutex::new(None)),
            latest_state: Arc::new(Mutex::new(SmtcState {
                playback_status: "Idle".to_string(),
                ..Default::default()
            })),
            stop_flag: Arc::new(AtomicBool::new(false)),
            force_refresh: Arc::new(AtomicBool::new(false)),
            join: Mutex::new(None),
        }
    }

    pub fn start(&self, app: AppHandle) {
        #[cfg(target_os = "windows")]
        {
            let Ok(mut guard) = self.join.lock() else {
                return;
            };
            if guard.is_some() {
                return;
            }
            self.stop_flag.store(false, Ordering::SeqCst);
            let stop_flag = self.stop_flag.clone();
            let force_refresh = self.force_refresh.clone();
            let preferred = self.preferred_process.clone();
            let latest = self.latest_state.clone();

            if let Ok(handle) = thread::Builder::new()
                .name("vox-smtc-watch".to_string())
                .spawn(move || {
                    windows_impl::run_smtc_loop(app, stop_flag, force_refresh, preferred, latest);
                })
            {
                *guard = Some(handle);
            }
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = app;
        }
    }

    pub fn stop(&self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        let handle = self.join.lock().ok().and_then(|mut g| g.take());
        if let Some(join) = handle {
            let _ = join.join();
        }
    }

    pub fn set_preferred_process(&self, process_name: Option<String>) {
        let normalized = process_name
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty());
        if let Ok(mut guard) = self.preferred_process.lock() {
            *guard = normalized;
        }
    }

    pub fn get_state(&self) -> SmtcState {
        self.latest_state
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn control(&self, action: SmtcAction) -> Result<bool, String> {
        #[cfg(target_os = "windows")]
        {
            let pref = self
                .preferred_process
                .lock()
                .ok()
                .and_then(|g| g.clone());
            windows_impl::send_control(action, pref.as_deref())
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = action;
            Err("SMTC media control is only supported on Windows.".to_string())
        }
    }

    pub fn seek(&self, position_ms: u64) -> Result<bool, String> {
        #[cfg(target_os = "windows")]
        {
            let pref = self
                .preferred_process
                .lock()
                .ok()
                .and_then(|g| g.clone());
            let ok = windows_impl::send_seek(position_ms, pref.as_deref())?;
            if ok {
                self.force_refresh.store(true, Ordering::SeqCst);
            }
            Ok(ok)
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = position_ms;
            Err("SMTC media seek is only supported on Windows.".to_string())
        }
    }
}

impl Drop for SmtcManager {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::{SmtcAction, SmtcState};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    use base64::engine::general_purpose::STANDARD as BASE64;
    use base64::Engine;
    use tauri::{AppHandle, Emitter};
    use windows::Foundation::TypedEventHandler;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
        MediaPropertiesChangedEventArgs,
        TimelinePropertiesChangedEventArgs,
    };
    use windows::Storage::Streams::{DataReader, IRandomAccessStreamReference};
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
    use windows_core::Ref;

    const WINDOWS_EPOCH_OFFSET_100NS: i64 = 116_444_736_000_000_000;
    const MAX_COVER_BYTES: usize = 4 * 1024 * 1024;
    const COVER_CHUNK_BYTES: usize = 65_536;
    const COVER_RECHECK_FIRST: Duration = Duration::from_millis(400);
    const COVER_RECHECK_FINAL: Duration = Duration::from_millis(1000);
    const POLL_INTERVAL: Duration = Duration::from_millis(250);
    const SLEEP_SLICE: Duration = Duration::from_millis(50);

    struct ComGuard(bool);
    impl ComGuard {
        fn init_mta() -> Self {
            unsafe {
                let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
                Self(hr.0 == 0 || hr.0 == 1)
            }
        }
    }
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe {
                    CoUninitialize();
                }
            }
        }
    }

    fn now_unix_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    fn win_datetime_to_unix_ms(universal_time: i64, fallback_ms: u64) -> u64 {
        if universal_time <= WINDOWS_EPOCH_OFFSET_100NS {
            return fallback_ms;
        }
        let ms = ((universal_time - WINDOWS_EPOCH_OFFSET_100NS) / 10_000) as u64;
        // Guard against bogus/stale player timestamps (> 24h drift)
        if ms > fallback_ms.saturating_add(86_400_000)
            || fallback_ms > ms.saturating_add(86_400_000)
        {
            return fallback_ms;
        }
        // Clamp slight future clock skew so frontend elapsed time never stalls at 0
        ms.min(fallback_ms)
    }

    fn stem_lower(name: &str) -> String {
        let lower = name.trim().to_lowercase();
        lower
            .strip_suffix(".exe")
            .unwrap_or(&lower)
            .trim()
            .to_string()
    }

    fn friendly_source_name(aumid: &str) -> String {
        let trimmed = aumid.trim();
        if trimmed.is_empty() {
            return "EXTERNAL AUDIO".to_string();
        }
        // Extract meaningful token from e.g. "cloudmusic.exe" or "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"
        let base = if let Some(after_bang) = trimmed.split('!').nth(1) {
            if !after_bang.trim().is_empty() {
                after_bang
            } else {
                trimmed
            }
        } else {
            trimmed
        };
        let without_ext = base
            .strip_suffix(".exe")
            .or_else(|| base.strip_suffix(".EXE"))
            .unwrap_or(base);
        let lower = without_ext.to_lowercase();
        if lower.contains("cloudmusic") {
            "CLOUDMUSIC".to_string()
        } else if lower.contains("qqmusic") {
            "QQMUSIC".to_string()
        } else if lower.contains("spotify") {
            "SPOTIFY".to_string()
        } else if lower.contains("foobar") {
            "FOOBAR2000".to_string()
        } else if lower.contains("kugou") {
            "KUGOU".to_string()
        } else if lower.contains("applemusic") {
            "APPLE MUSIC".to_string()
        } else {
            let short = without_ext
                .rsplit(['.', '\\', '/'])
                .next()
                .unwrap_or(without_ext)
                .trim();
            if short.is_empty() {
                "EXTERNAL AUDIO".to_string()
            } else {
                short.to_uppercase()
            }
        }
    }

    fn pick_session(
        mgr: &GlobalSystemMediaTransportControlsSessionManager,
        preferred_process: Option<&str>,
    ) -> Option<GlobalSystemMediaTransportControlsSession> {
        let sessions = mgr.GetSessions().ok();
        if let (Some(pref), Some(ref list)) = (preferred_process, &sessions) {
            let target_stem = stem_lower(pref);
            if !target_stem.is_empty() {
                let count = list.Size().unwrap_or(0);
                let mut matched: Option<GlobalSystemMediaTransportControlsSession> = None;
                for i in 0..count {
                    let Ok(s) = list.GetAt(i) else { continue };
                    let aumid = s
                        .SourceAppUserModelId()
                        .map(|h| h.to_string().to_lowercase())
                        .unwrap_or_default();
                    if aumid.contains(&target_stem) {
                        let is_playing = s
                            .GetPlaybackInfo()
                            .and_then(|p| p.PlaybackStatus())
                            .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                            .unwrap_or(false);
                        if is_playing {
                            return Some(s);
                        }
                        if matched.is_none() {
                            matched = Some(s);
                        }
                    }
                }
                if matched.is_some() {
                    return matched;
                }
            }
        }

        if let Ok(cur) = mgr.GetCurrentSession() {
            return Some(cur);
        }

        if let Some(list) = sessions {
            let count = list.Size().unwrap_or(0);
            for i in 0..count {
                let Ok(s) = list.GetAt(i) else { continue };
                let is_playing = s
                    .GetPlaybackInfo()
                    .and_then(|p| p.PlaybackStatus())
                    .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                    .unwrap_or(false);
                if is_playing {
                    return Some(s);
                }
            }
            if count > 0 {
                return list.GetAt(0).ok();
            }
        }

        None
    }

    fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
        if bytes.len() >= 8 && bytes[..8] == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] {
            Some("image/png")
        } else if bytes.len() >= 3 && bytes[..3] == [0xFF, 0xD8, 0xFF] {
            Some("image/jpeg")
        } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
            Some("image/webp")
        } else if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
            Some("image/bmp")
        } else {
            None
        }
    }

    fn fnv1a_64(bytes: &[u8]) -> u64 {
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for b in bytes {
            hash ^= *b as u64;
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        hash
    }

    fn read_thumbnail_with_hash(
        thumb_ref: &IRandomAccessStreamReference,
    ) -> Option<(u64, usize, Vec<u8>, &'static str)> {
        let stream = thumb_ref.OpenReadAsync().ok()?.join().ok()?;
        let _ = stream.Seek(0);
        let size = stream.Size().ok()?;
        if size == 0 || size as usize > MAX_COVER_BYTES {
            return None;
        }

        let total = size as usize;
        let reader = DataReader::CreateDataReader(&stream).ok()?;
        let mut bytes = Vec::with_capacity(total);
        while bytes.len() < total {
            let remaining = (total - bytes.len()).min(COVER_CHUNK_BYTES) as u32;
            let loaded = reader.LoadAsync(remaining).ok()?.join().ok()?;
            if loaded == 0 {
                break;
            }
            let mut chunk = vec![0u8; loaded as usize];
            reader.ReadBytes(&mut chunk).ok()?;
            bytes.extend_from_slice(&chunk);
        }
        if bytes.len() < 12 {
            return None;
        }

        let mime = detect_image_mime(&bytes)?;
        let hash = fnv1a_64(&bytes);
        let len = bytes.len();
        Some((hash, len, bytes, mime))
    }

    fn states_meaningfully_differ(prev: &SmtcState, next: &SmtcState) -> bool {
        if prev.has_session != next.has_session
            || prev.title != next.title
            || prev.artist != next.artist
            || prev.album != next.album
            || prev.source_app != next.source_app
            || prev.playback_status != next.playback_status
            || prev.has_timeline != next.has_timeline
            || prev.can_seek != next.can_seek
            || prev.duration_ms != next.duration_ms
            || prev.cover_data_url != next.cover_data_url
        {
            return true;
        }
        // Avoid spurious drift events when player reports no timeline (e.g. NetEase PC native SMTC)
        if !prev.has_timeline && !next.has_timeline {
            return false;
        }
        // Check timeline drift (seek or external correction > 750ms beyond linear playback)
        let now_elapsed = next.last_updated_ms.saturating_sub(prev.last_updated_ms);
        let expected_pos = if prev.playback_status == "Playing" {
            prev.position_ms.saturating_add(now_elapsed)
        } else {
            prev.position_ms
        };
        let drift = expected_pos.abs_diff(next.position_ms);
        drift > 750
    }

    struct SessionSubs {
        session: GlobalSystemMediaTransportControlsSession,
        timeline_token: Option<i64>,
        media_token: Option<i64>,
    }

    fn detach_session_handlers(sub_opt: &mut Option<SessionSubs>) {
        if let Some(sub) = sub_opt.take() {
            if let Some(token) = sub.timeline_token {
                let _ = sub.session.RemoveTimelinePropertiesChanged(token);
            }
            if let Some(token) = sub.media_token {
                let _ = sub.session.RemoveMediaPropertiesChanged(token);
            }
        }
    }

    pub fn run_smtc_loop(
        app: AppHandle,
        stop_flag: Arc<AtomicBool>,
        force_refresh: Arc<AtomicBool>,
        preferred_process: Arc<Mutex<Option<String>>>,
        latest_state: Arc<Mutex<SmtcState>>,
    ) {
        let _com = ComGuard::init_mta();

        let Ok(op) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync() else {
            return;
        };
        let Ok(mgr) = op.join() else {
            return;
        };

        let timeline_dirty = Arc::new(AtomicBool::new(false));
        let media_dirty = Arc::new(AtomicBool::new(false));
        let mut subscribed_aumid = String::new();
        let mut session_subs: Option<SessionSubs> = None;

        let mut cached_track_key = String::new();
        let mut cached_cover: Option<String> = None;
        let mut cached_cover_sig: Option<(u64, usize)> = None;
        let mut prev_track_cover_sig: Option<(u64, usize)> = None;
        let mut track_changed_at: Option<Instant> = None;
        let mut recheck_400_done = false;
        let mut recheck_1000_done = false;
        let mut force_emit_until: Option<Instant> = None;
        let mut prev_state = SmtcState {
            playback_status: "Idle".to_string(),
            ..Default::default()
        };

        while !stop_flag.load(Ordering::Relaxed) {
            let timeline_fired = timeline_dirty.swap(false, Ordering::Relaxed);
            let media_fired = media_dirty.swap(false, Ordering::Relaxed);
            let forced = force_refresh.swap(false, Ordering::Relaxed);
            if forced {
                force_emit_until = Some(Instant::now() + Duration::from_millis(1200));
            }
            let pref = preferred_process.lock().ok().and_then(|g| g.clone());
            let now_ms = now_unix_ms();

            let next_state = if let Some(session) = pick_session(&mgr, pref.as_deref()) {
                let aumid = session
                    .SourceAppUserModelId()
                    .map(|h| h.to_string())
                    .unwrap_or_default();
                let session_changed = aumid != subscribed_aumid || session_subs.is_none();
                if session_changed {
                    detach_session_handlers(&mut session_subs);
                    subscribed_aumid = aumid.clone();
                    let tl_flag = timeline_dirty.clone();
                    let tl_handler = TypedEventHandler::<
                        GlobalSystemMediaTransportControlsSession,
                        TimelinePropertiesChangedEventArgs,
                    >::new(
                        move |_sender: Ref<GlobalSystemMediaTransportControlsSession>,
                              _args: Ref<TimelinePropertiesChangedEventArgs>| {
                            tl_flag.store(true, Ordering::Relaxed);
                            Ok(())
                        },
                    );
                    let mp_flag = media_dirty.clone();
                    let mp_handler = TypedEventHandler::<
                        GlobalSystemMediaTransportControlsSession,
                        MediaPropertiesChangedEventArgs,
                    >::new(
                        move |_sender: Ref<GlobalSystemMediaTransportControlsSession>,
                              _args: Ref<MediaPropertiesChangedEventArgs>| {
                            mp_flag.store(true, Ordering::Relaxed);
                            Ok(())
                        },
                    );
                    let timeline_token = session.TimelinePropertiesChanged(&tl_handler).ok();
                    let media_token = session.MediaPropertiesChanged(&mp_handler).ok();
                    session_subs = Some(SessionSubs {
                        session: session.clone(),
                        timeline_token,
                        media_token,
                    });
                }
                let source_app = friendly_source_name(&aumid);

                let (status_str, ctrl_can_seek) = if let Ok(playback_info) = session.GetPlaybackInfo() {
                    let st = playback_info
                        .PlaybackStatus()
                        .map(|st| {
                            if st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing {
                                "Playing"
                            } else if st
                                == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused
                            {
                                "Paused"
                            } else {
                                "Stopped"
                            }
                        })
                        .unwrap_or("Stopped")
                        .to_string();
                    let seek_enabled = playback_info
                        .Controls()
                        .ok()
                        .and_then(|c| c.IsPlaybackPositionEnabled().ok())
                        .unwrap_or(false);
                    (st, seek_enabled)
                } else {
                    ("Stopped".to_string(), false)
                };

                let (position_ms, duration_ms, raw_updated_ms, has_valid_range) =
                    if let Ok(tl) = session.GetTimelineProperties() {
                        let start_ticks = tl.StartTime().map(|t| t.Duration).unwrap_or(0);
                        let end_ticks = tl.EndTime().map(|t| t.Duration).unwrap_or(0);
                        let pos_ticks = tl.Position().map(|t| t.Duration).unwrap_or(0);
                        let valid_range = end_ticks > start_ticks;
                        let pos = ((pos_ticks - start_ticks).max(0) as u64) / 10_000;
                        let end = ((end_ticks - start_ticks).max(0) as u64) / 10_000;
                        let updated = tl
                            .LastUpdatedTime()
                            .map(|dt| win_datetime_to_unix_ms(dt.UniversalTime, now_ms))
                            .unwrap_or(now_ms);
                        (pos, end, updated, valid_range)
                    } else {
                        (0, 0, now_ms, false)
                    };
                let can_seek = ctrl_can_seek && has_valid_range;

                let mut title = String::new();
                let mut artist = String::new();
                let mut album = String::new();
                let mut thumb_ref: Option<IRandomAccessStreamReference> = None;

                if let Ok(props_op) = session.TryGetMediaPropertiesAsync() {
                    if let Ok(props) = props_op.join() {
                        title = props.Title().map(|h| h.to_string()).unwrap_or_default();
                        // Pass full Artist string verbatim (zero truncation)
                        artist = props.Artist().map(|h| h.to_string()).unwrap_or_default();
                        album = props
                            .AlbumTitle()
                            .map(|h| h.to_string())
                            .unwrap_or_default();
                        thumb_ref = props.Thumbnail().ok();
                    }
                }

                // Track switch + hash-based cover change detection + 400ms/1000ms delayed recheck
                let track_key = format!("{source_app}|{title}|{artist}|{album}");
                let track_changed = track_key != cached_track_key;
                if track_changed {
                    cached_track_key = track_key;
                    prev_track_cover_sig = cached_cover_sig;
                    cached_cover = None;
                    cached_cover_sig = None;
                    track_changed_at = Some(Instant::now());
                    recheck_400_done = false;
                    recheck_1000_done = false;
                }

                let elapsed_since_change = track_changed_at
                    .map(|t| t.elapsed())
                    .unwrap_or(Duration::ZERO);
                let hit_400 = !recheck_400_done && elapsed_since_change >= COVER_RECHECK_FIRST;
                let hit_1000 = !recheck_1000_done && elapsed_since_change >= COVER_RECHECK_FINAL;
                let should_read_thumb =
                    track_changed || media_fired || (cached_cover.is_none() && (hit_400 || hit_1000));

                if hit_400 {
                    recheck_400_done = true;
                }
                if hit_1000 {
                    recheck_1000_done = true;
                }

                if should_read_thumb {
                    if let Some(ref tr) = thumb_ref {
                        if let Some((hash, len, bytes, mime)) = read_thumbnail_with_hash(tr) {
                            let sig = (hash, len);
                            let same_as_prev_track = prev_track_cover_sig == Some(sig);
                            // Reject stale previous-track cover until final 1000ms check (supports same-album tracks)
                            if sig != cached_cover_sig.unwrap_or((0, 0))
                                && (!same_as_prev_track || hit_1000)
                            {
                                cached_cover_sig = Some(sig);
                                cached_cover = Some(format!(
                                    "data:{mime};base64,{}",
                                    BASE64.encode(&bytes)
                                ));
                            }
                        }
                    }
                }

                let has_timeline = duration_ms > 0 || position_ms > 0;
                // Strictly leave last_updated_ms = 0 when player provides no timeline
                let last_updated_ms = if has_timeline { raw_updated_ms } else { 0 };

                #[cfg(debug_assertions)]
                if session_changed || track_changed {
                    eprintln!(
                        "[VOX CAELI][SMTC] aumid={} can_seek={} (ctrl={} range={}) has_timeline={} dur_ms={}",
                        aumid, can_seek, ctrl_can_seek, has_valid_range, has_timeline, duration_ms
                    );
                }

                let has_session = !title.trim().is_empty() || status_str == "Playing";
                SmtcState {
                    has_session,
                    title,
                    artist,
                    album,
                    source_app,
                    playback_status: status_str,
                    has_timeline,
                    can_seek,
                    position_ms,
                    duration_ms,
                    last_updated_ms,
                    cover_data_url: cached_cover.clone(),
                }
            } else {
                detach_session_handlers(&mut session_subs);
                subscribed_aumid.clear();
                cached_track_key.clear();
                cached_cover = None;
                cached_cover_sig = None;
                prev_track_cover_sig = None;
                track_changed_at = None;
                recheck_400_done = false;
                recheck_1000_done = false;
                SmtcState {
                    playback_status: "Idle".to_string(),
                    has_timeline: false,
                    last_updated_ms: 0,
                    ..Default::default()
                }
            };

            let post_seek_window = force_emit_until
                .map(|deadline| Instant::now() <= deadline)
                .unwrap_or(false);
            if forced
                || (post_seek_window && timeline_fired)
                || states_meaningfully_differ(&prev_state, &next_state)
            {
                prev_state = next_state.clone();
                if let Ok(mut guard) = latest_state.lock() {
                    *guard = next_state.clone();
                }
                let _ = app.emit("vox-smtc-update", &next_state);
            }

            let mut waited = Duration::ZERO;
            while waited < POLL_INTERVAL {
                if stop_flag.load(Ordering::Relaxed)
                    || force_refresh.load(Ordering::Relaxed)
                    || timeline_dirty.load(Ordering::Relaxed)
                    || media_dirty.load(Ordering::Relaxed)
                {
                    break;
                }
                let step = SLEEP_SLICE.min(POLL_INTERVAL.saturating_sub(waited));
                std::thread::sleep(step);
                waited += step;
            }
        }

        detach_session_handlers(&mut session_subs);
    }

    pub fn send_control(action: SmtcAction, preferred_process: Option<&str>) -> Result<bool, String> {
        let _com = ComGuard::init_mta();
        let mgr = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|e| format!("SMTC manager request failed: {e}"))?
            .join()
            .map_err(|e| format!("SMTC manager join failed: {e}"))?;
        let Some(session) = pick_session(&mgr, preferred_process) else {
            return Ok(false);
        };
        let op = match action {
            SmtcAction::TogglePlayPause => session.TryTogglePlayPauseAsync(),
            SmtcAction::Next => session.TrySkipNextAsync(),
            SmtcAction::Previous => session.TrySkipPreviousAsync(),
        }
        .map_err(|e| format!("SMTC control call failed: {e}"))?;
        op.join()
            .map_err(|e| format!("SMTC control join failed: {e}"))
    }

    pub fn send_seek(position_ms: u64, preferred_process: Option<&str>) -> Result<bool, String> {
        let _com = ComGuard::init_mta();
        let mgr = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|e| format!("SMTC manager request failed: {e}"))?
            .join()
            .map_err(|e| format!("SMTC manager join failed: {e}"))?;
        let Some(session) = pick_session(&mgr, preferred_process) else {
            return Ok(false);
        };
        let Ok(tl) = session.GetTimelineProperties() else {
            return Ok(false);
        };
        let start_ticks = tl.StartTime().map(|t| t.Duration).unwrap_or(0);
        let end_ticks = tl.EndTime().map(|t| t.Duration).unwrap_or(0);
        if end_ticks <= start_ticks {
            return Ok(false);
        }
        let offset_ticks = (position_ms.min((i64::MAX / 10_000) as u64) as i64).saturating_mul(10_000);
        let target_ticks = start_ticks.saturating_add(offset_ticks).clamp(start_ticks, end_ticks);
        let op = session
            .TryChangePlaybackPositionAsync(target_ticks)
            .map_err(|e| format!("SMTC seek call failed: {e}"))?;
        op.join()
            .map_err(|e| format!("SMTC seek join failed: {e}"))
    }
}
