use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioProcessInfo {
    pub pid: u32,
    pub name: String,
    pub display_name: String,
    pub is_active: bool,
}

struct CaptureHandle {
    stop_flag: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

pub struct AudioCaptureManager {
    active: Mutex<Option<CaptureHandle>>,
}

impl AudioCaptureManager {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(None),
        }
    }

    pub fn stop(&self) {
        let handle = self.active.lock().ok().and_then(|mut g| g.take());
        if let Some(mut h) = handle {
            h.stop_flag.store(true, Ordering::SeqCst);
            if let Some(join) = h.join.take() {
                let _ = join.join();
            }
        }
    }

    pub fn start(
        &self,
        mode: &str,
        target_pid: Option<u32>,
        channel: Channel<InvokeResponseBody>,
    ) -> Result<(), String> {
        self.stop();

        #[cfg(target_os = "windows")]
        {
            let mode_owned = mode.to_string();
            let stop_flag = Arc::new(AtomicBool::new(false));
            let worker_stop = stop_flag.clone();

            let join = thread::Builder::new()
                .name("vox-wasapi-fft".to_string())
                .spawn(move || {
                    if let Err(_err) =
                        windows_impl::run_capture_loop(&mode_owned, target_pid, worker_stop, channel)
                    {
                        #[cfg(debug_assertions)]
                        eprintln!("[VOX CAELI] WASAPI capture stopped: {_err}");
                    }
                })
                .map_err(|e| format!("Failed to spawn capture thread: {e}"))?;

            if let Ok(mut guard) = self.active.lock() {
                *guard = Some(CaptureHandle {
                    stop_flag,
                    join: Some(join),
                });
            }
            Ok(())
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = (mode, target_pid, channel);
            Err("External WASAPI audio capture is only supported on Windows.".to_string())
        }
    }
}

impl Drop for AudioCaptureManager {
    fn drop(&mut self) {
        self.stop();
    }
}

pub fn list_audio_processes() -> Vec<AudioProcessInfo> {
    #[cfg(target_os = "windows")]
    {
        windows_impl::enumerate_audio_processes()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::AudioProcessInfo;
    use std::collections::{HashMap, HashSet};
    use std::f32::consts::PI;
    use std::mem::{size_of, ManuallyDrop};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Condvar, Mutex};
    use std::time::{Duration, Instant};

    use realfft::RealFftPlanner;
    use tauri::ipc::{Channel, InvokeResponseBody};
    use windows::core::{implement, Interface, Ref, HRESULT};
    use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
    use windows::Win32::Media::Audio::{
        eConsole, eRender, ActivateAudioInterfaceAsync, AudioSessionStateActive,
        IAudioCaptureClient, IAudioClient, IAudioSessionControl2, IAudioSessionManager2,
        IActivateAudioInterfaceAsyncOperation, IActivateAudioInterfaceCompletionHandler,
        IActivateAudioInterfaceCompletionHandler_Impl, IMMDeviceEnumerator, MMDeviceEnumerator,
        AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
        AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
        AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0,
        AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
        PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
        WAVEFORMATEX, WAVE_FORMAT_PCM,
    };
    use windows::Win32::Media::Multimedia::WAVE_FORMAT_IEEE_FLOAT;
    use windows::Win32::System::Com::StructuredStorage::{
        PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IAgileObject,
        IAgileObject_Impl, BLOB, CLSCTX_ALL, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
    use windows::Win32::System::Variant::VT_BLOB;

    const FFT_SIZE: usize = 2048;
    const SPECTRUM_BINS: usize = FFT_SIZE / 2; // 1024
    const TARGET_SAMPLE_RATE: u32 = 48_000;
    const TARGET_CHANNELS: u16 = 2;
    // Match BrowserLocalAudioProvider & W3C AnalyserNode exactly
    const MIN_DB: f32 = -90.0;
    const MAX_DB: f32 = -6.0;
    const DB_RANGE: f32 = MAX_DB - MIN_DB;
    const ATTACK_SMOOTHING: f32 = 0.20; // Fast rising edge (~80% per 60Hz frame)
    const RELEASE_SMOOTHING: f32 = 0.75; // Smooth orchestral tail

    // Musical slow Soft AGC (preserves full intro-to-climax dynamic contrast)
    const AGC_TARGET_PEAK: f32 = 0.78;
    const AGC_MIN_GAIN: f32 = 0.5;
    const AGC_MAX_GAIN: f32 = 16.0; // Up to +24 dB compensation
    const AGC_SILENCE_PEAK: f32 = 0.001; // -60 dBFS freeze gate
    const AGC_ATTACK_TAU: f32 = 0.35; // s: tracks climaxes smoothly
    const AGC_RELEASE_TAU: f32 = 7.0; // s: preserves full dynamic range
    const AGC_GAIN_SMOOTH_TAU: f32 = 0.12; // s: click-free gain changes
    const LIMITER_KNEE: f32 = 0.85;

    const WATCHDOG_TIMEOUT: Duration = Duration::from_millis(38);
    const WATCHDOG_ZERO_SAMPLES: usize = 480; // ~10ms @ 48kHz
    const PUSH_INTERVAL: Duration = Duration::from_millis(14); // ~60-70Hz fresh stream
    const IDLE_SILENCE_PACKETS: u32 = 36; // ~500ms zero tail before entering low-CPU idle
    const PACKET_HEADER_LEN: usize = 8;
    const PACKET_LEN: usize = PACKET_HEADER_LEN + SPECTRUM_BINS; // 1032 bytes

    // Known media players ordered by priority boost
    const KNOWN_PLAYERS: &[&str] = &[
        "cloudmusic.exe",
        "qqmusic.exe",
        "spotify.exe",
        "foobar2000.exe",
        "kugou.exe",
        "kwmusic.exe",
        "musicbee.exe",
        "aimp.exe",
        "lx-music-desktop.exe",
        "yesplaymusic.exe",
        "cider.exe",
        "applemusic.exe",
        "tidal.exe",
        "vlc.exe",
        "potplayermini64.exe",
        "potplayermini.exe",
        "chrome.exe",
        "msedge.exe",
        "firefox.exe",
    ];

    struct ComGuard(bool);
    impl ComGuard {
        fn init_mta() -> Self {
            unsafe {
                let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
                // S_OK (0) or S_FALSE (1) require balanced CoUninitialize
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

    struct EventGuard(HANDLE);
    impl Drop for EventGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    struct RawProcEntry {
        pid: u32,
        parent_pid: u32,
        name: String,
        lower_name: String,
    }

    fn format_display_name(exe_name: &str) -> String {
        let stem = exe_name
            .strip_suffix(".exe")
            .or_else(|| exe_name.strip_suffix(".EXE"))
            .unwrap_or(exe_name)
            .trim();
        if stem.is_empty() {
            "EXTERNAL AUDIO".to_string()
        } else {
            stem.to_uppercase()
        }
    }

    fn known_player_rank(lower_name: &str) -> Option<usize> {
        KNOWN_PLAYERS.iter().position(|&k| k == lower_name)
    }

    fn snapshot_processes() -> HashMap<u32, RawProcEntry> {
        let mut map = HashMap::new();
        unsafe {
            let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
                return map;
            };
            if snap.is_invalid() {
                return map;
            }
            let mut entry = PROCESSENTRY32W {
                dwSize: size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            if Process32FirstW(snap, &mut entry).is_ok() {
                loop {
                    let end = entry
                        .szExeFile
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(entry.szExeFile.len());
                    let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
                    let lower_name = name.to_lowercase();
                    map.insert(
                        entry.th32ProcessID,
                        RawProcEntry {
                            pid: entry.th32ProcessID,
                            parent_pid: entry.th32ParentProcessID,
                            name,
                            lower_name,
                        },
                    );
                    if Process32NextW(snap, &mut entry).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
        }
        map
    }

    fn collect_audio_session_pids() -> (HashSet<u32>, HashSet<u32>) {
        let mut all_session_pids = HashSet::new();
        let mut active_session_pids = HashSet::new();

        let _com = ComGuard::init_mta();
        unsafe {
            let Ok(enumerator): Result<IMMDeviceEnumerator, _> =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            else {
                return (all_session_pids, active_session_pids);
            };
            let Ok(device) = enumerator.GetDefaultAudioEndpoint(eRender, eConsole) else {
                return (all_session_pids, active_session_pids);
            };
            let Ok(session_mgr) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
                return (all_session_pids, active_session_pids);
            };
            let Ok(session_enum) = session_mgr.GetSessionEnumerator() else {
                return (all_session_pids, active_session_pids);
            };
            let Ok(count) = session_enum.GetCount() else {
                return (all_session_pids, active_session_pids);
            };
            for i in 0..count {
                let Ok(ctrl) = session_enum.GetSession(i) else {
                    continue;
                };
                let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                let Ok(pid) = ctrl2.GetProcessId() else {
                    continue;
                };
                if pid == 0 {
                    continue;
                }
                all_session_pids.insert(pid);
                if let Ok(state) = ctrl2.GetState() {
                    if state == AudioSessionStateActive {
                        active_session_pids.insert(pid);
                    }
                }
            }
        }
        (all_session_pids, active_session_pids)
    }

    pub fn enumerate_audio_processes() -> Vec<AudioProcessInfo> {
        let self_pid = std::process::id();
        let procs = snapshot_processes();
        let (all_sessions, active_sessions) = collect_audio_session_pids();

        // Group candidates by lowercase exe name
        let mut grouped: HashMap<String, Vec<&RawProcEntry>> = HashMap::new();
        for entry in procs.values() {
            if entry.pid == 0 || entry.pid == self_pid {
                continue;
            }
            let is_known = known_player_rank(&entry.lower_name).is_some();
            let has_session = all_sessions.contains(&entry.pid);
            if is_known || has_session {
                grouped
                    .entry(entry.lower_name.clone())
                    .or_default()
                    .push(entry);
            }
        }

        let mut results: Vec<(usize, bool, AudioProcessInfo)> = Vec::new();
        for (lower, entries) in grouped {
            // Prefer an active WASAPI session PID; otherwise pick root parent of same exe tree
            let is_active = entries.iter().any(|e| active_sessions.contains(&e.pid));
            let active_pick = entries.iter().find(|e| active_sessions.contains(&e.pid));
            let chosen = if let Some(a) = active_pick {
                // If parent shares the same exe name (Electron/CEF), use root parent so process-tree loopback covers all children
                let mut cur = *a;
                let mut visited = HashSet::new();
                visited.insert(cur.pid);
                while let Some(parent) = procs.get(&cur.parent_pid) {
                    if parent.lower_name == lower && visited.insert(parent.pid) {
                        cur = parent;
                    } else {
                        break;
                    }
                }
                cur
            } else {
                let mut root_pick = entries[0];
                for e in &entries {
                    let parent_same = procs
                        .get(&e.parent_pid)
                        .map(|p| p.lower_name == lower)
                        .unwrap_or(false);
                    if !parent_same {
                        root_pick = e;
                        break;
                    }
                }
                root_pick
            };

            let rank = known_player_rank(&lower).unwrap_or(1000);
            results.push((
                rank,
                is_active,
                AudioProcessInfo {
                    pid: chosen.pid,
                    name: chosen.name.clone(),
                    display_name: format_display_name(&chosen.name),
                    is_active,
                },
            ));
        }

        results.sort_by(|a, b| {
            let a_known = a.0 < 1000;
            let b_known = b.0 < 1000;
            let tier_a = match (a.1, a_known) {
                (true, true) => 0,
                (false, true) => 1,
                (true, false) => 2,
                (false, false) => 3,
            };
            let tier_b = match (b.1, b_known) {
                (true, true) => 0,
                (false, true) => 1,
                (true, false) => 2,
                (false, false) => 3,
            };
            tier_a
                .cmp(&tier_b)
                .then_with(|| a.0.cmp(&b.0))
                .then_with(|| a.2.name.to_lowercase().cmp(&b.2.name.to_lowercase()))
        });

        results.into_iter().map(|(_, _, info)| info).collect()
    }

    #[implement(IActivateAudioInterfaceCompletionHandler, IAgileObject)]
    struct ActivationHandler {
        signal: Arc<(Mutex<bool>, Condvar)>,
    }

    impl IAgileObject_Impl for ActivationHandler_Impl {}

    impl IActivateAudioInterfaceCompletionHandler_Impl for ActivationHandler_Impl {
        fn ActivateCompleted(
            &self,
            _activateoperation: Ref<IActivateAudioInterfaceAsyncOperation>,
        ) -> windows_core::Result<()> {
            let (lock, cvar) = &*self.signal;
            if let Ok(mut done) = lock.lock() {
                *done = true;
                cvar.notify_all();
            }
            Ok(())
        }
    }

    fn standard_float_format() -> WAVEFORMATEX {
        let block_align = TARGET_CHANNELS * 4;
        WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_IEEE_FLOAT as u16,
            nChannels: TARGET_CHANNELS,
            nSamplesPerSec: TARGET_SAMPLE_RATE,
            nAvgBytesPerSec: TARGET_SAMPLE_RATE * block_align as u32,
            nBlockAlign: block_align,
            wBitsPerSample: 32,
            cbSize: 0,
        }
    }

    unsafe fn activate_process_loopback_client(pid: u32) -> Result<IAudioClient, String> {
        let mut activation_params = AUDIOCLIENT_ACTIVATION_PARAMS {
            ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
            Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
                ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                    TargetProcessId: pid,
                    ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
                },
            },
        };

        // Wrap stack-backed VT_BLOB PROPVARIANT in ManuallyDrop so Drop never frees stack memory
        let prop_variant = ManuallyDrop::new(PROPVARIANT {
            Anonymous: PROPVARIANT_0 {
                Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                    vt: VT_BLOB,
                    wReserved1: 0,
                    wReserved2: 0,
                    wReserved3: 0,
                    Anonymous: PROPVARIANT_0_0_0 {
                        blob: BLOB {
                            cbSize: size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                            pBlobData: &mut activation_params as *mut _ as *mut u8,
                        },
                    },
                }),
            },
        });

        let signal = Arc::new((Mutex::new(false), Condvar::new()));
        let handler: IActivateAudioInterfaceCompletionHandler = ActivationHandler {
            signal: signal.clone(),
        }
        .into();

        let op = ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*prop_variant),
            &handler,
        )
        .map_err(|e| format!("ActivateAudioInterfaceAsync failed: {e}"))?;

        let (lock, cvar) = &*signal;
        let done = lock
            .lock()
            .map_err(|_| "Activation mutex poisoned".to_string())?;
        let (_guard, wait_res) = cvar
            .wait_timeout_while(done, Duration::from_secs(3), |finished| !*finished)
            .map_err(|_| "Activation condvar wait failed".to_string())?;
        if wait_res.timed_out() {
            return Err("Process loopback activation timed out".to_string());
        }

        let mut activate_hr = HRESULT(0);
        let mut activated_unknown = None;
        op.GetActivateResult(&mut activate_hr, &mut activated_unknown)
            .map_err(|e| format!("GetActivateResult failed: {e}"))?;
        if activate_hr.is_err() {
            return Err(format!(
                "Process loopback activation HRESULT error: 0x{:08X}",
                activate_hr.0
            ));
        }

        let unknown =
            activated_unknown.ok_or_else(|| "Activated audio interface is null".to_string())?;
        unknown
            .cast::<IAudioClient>()
            .map_err(|e| format!("Cast to IAudioClient failed: {e}"))
    }

    #[derive(Clone, Copy)]
    enum SampleFormat {
        Float32,
        Pcm16,
    }

    struct InitializedCapture {
        client: IAudioClient,
        capture: IAudioCaptureClient,
        event: Option<EventGuard>,
        sample_rate: u32,
        channels: usize,
        sample_fmt: SampleFormat,
    }

    unsafe fn init_process_capture(pid: u32) -> Result<InitializedCapture, String> {
        let client = activate_process_loopback_client(pid)?;
        // NEVER call GetMixFormat() on Process Loopback (returns E_NOTIMPL)
        let wfx = standard_float_format();
        let event_handle = CreateEventW(None, false, false, None)
            .map_err(|e| format!("CreateEventW failed: {e}"))?;
        let event_guard = EventGuard(event_handle);

        let flags_event = AUDCLNT_STREAMFLAGS_LOOPBACK
            | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
            | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
            | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;

        let mut init_res = client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            flags_event,
            0, // Request engine minimum default period (~10ms)
            0,
            &wfx,
            None,
        );
        if init_res.is_err() {
            init_res = client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                flags_event,
                200_000, // Fallback 20ms
                0,
                &wfx,
                None,
            );
        }

        let use_event = if init_res.is_ok() {
            client.SetEventHandle(event_guard.0).is_ok()
        } else {
            let flags_poll = AUDCLNT_STREAMFLAGS_LOOPBACK
                | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
            if client
                .Initialize(AUDCLNT_SHAREMODE_SHARED, flags_poll, 0, 0, &wfx, None)
                .is_err()
            {
                client
                    .Initialize(AUDCLNT_SHAREMODE_SHARED, flags_poll, 200_000, 0, &wfx, None)
                    .map_err(|e| format!("Process loopback Initialize failed: {e}"))?;
            }
            false
        };

        let capture: IAudioCaptureClient = client
            .GetService()
            .map_err(|e| format!("GetService(IAudioCaptureClient) failed: {e}"))?;
        client
            .Start()
            .map_err(|e| format!("IAudioClient::Start failed: {e}"))?;

        Ok(InitializedCapture {
            client,
            capture,
            event: if use_event { Some(event_guard) } else { None },
            sample_rate: TARGET_SAMPLE_RATE,
            channels: TARGET_CHANNELS as usize,
            sample_fmt: SampleFormat::Float32,
        })
    }

    unsafe fn init_system_capture() -> Result<InitializedCapture, String> {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|e| format!("CoCreateInstance(MMDeviceEnumerator) failed: {e}"))?;
        let device = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("GetDefaultAudioEndpoint failed: {e}"))?;
        let client: IAudioClient = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("Device Activate(IAudioClient) failed: {e}"))?;

        let wfx = standard_float_format();
        let event_handle = CreateEventW(None, false, false, None)
            .map_err(|e| format!("CreateEventW failed: {e}"))?;
        let event_guard = EventGuard(event_handle);

        let flags_event = AUDCLNT_STREAMFLAGS_LOOPBACK
            | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
            | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
            | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;

        let sample_rate: u32;
        let channels: usize;
        let sample_fmt: SampleFormat;

        let sys_event_ok = client
            .Initialize(AUDCLNT_SHAREMODE_SHARED, flags_event, 0, 0, &wfx, None)
            .is_ok()
            || client
                .Initialize(AUDCLNT_SHAREMODE_SHARED, flags_event, 200_000, 0, &wfx, None)
                .is_ok();

        if sys_event_ok && client.SetEventHandle(event_guard.0).is_ok() {
            sample_rate = TARGET_SAMPLE_RATE;
            channels = TARGET_CHANNELS as usize;
            sample_fmt = SampleFormat::Float32;
        } else {
            // Fresh client in case first Initialize consumed the state
            let client_fb: IAudioClient = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|e| format!("Fallback Activate(IAudioClient) failed: {e}"))?;
            let flags_poll = AUDCLNT_STREAMFLAGS_LOOPBACK
                | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
            let poll_ok = client_fb
                .Initialize(AUDCLNT_SHAREMODE_SHARED, flags_poll, 0, 0, &wfx, None)
                .is_ok()
                || client_fb
                    .Initialize(AUDCLNT_SHAREMODE_SHARED, flags_poll, 200_000, 0, &wfx, None)
                    .is_ok();
            if poll_ok {
                let capture: IAudioCaptureClient = client_fb
                    .GetService()
                    .map_err(|e| format!("GetService(IAudioCaptureClient) failed: {e}"))?;
                client_fb
                    .Start()
                    .map_err(|e| format!("IAudioClient::Start failed: {e}"))?;
                return Ok(InitializedCapture {
                    client: client_fb,
                    capture,
                    event: None,
                    sample_rate: TARGET_SAMPLE_RATE,
                    channels: TARGET_CHANNELS as usize,
                    sample_fmt: SampleFormat::Float32,
                });
            }

            // Final fallback: device native mix format
            let client_nat: IAudioClient = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|e| format!("Native Activate(IAudioClient) failed: {e}"))?;
            let mix_ptr = client_nat
                .GetMixFormat()
                .map_err(|e| format!("GetMixFormat failed: {e}"))?;
            let mix_wfx = *mix_ptr;
            let nat_sr = mix_wfx.nSamplesPerSec;
            let nat_ch = (mix_wfx.nChannels as usize).max(1);
            const WAVE_FORMAT_EXTENSIBLE_TAG: u16 = 0xFFFE;
            let nat_fmt = if mix_wfx.wFormatTag == WAVE_FORMAT_PCM as u16
                || (mix_wfx.wBitsPerSample == 16 && mix_wfx.wFormatTag != WAVE_FORMAT_EXTENSIBLE_TAG)
            {
                SampleFormat::Pcm16
            } else {
                SampleFormat::Float32
            };
            let res = client_nat.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK,
                200_000,
                0,
                mix_ptr,
                None,
            );
            CoTaskMemFree(Some(mix_ptr as *const _));
            res.map_err(|e| format!("Native loopback Initialize failed: {e}"))?;

            let capture: IAudioCaptureClient = client_nat
                .GetService()
                .map_err(|e| format!("GetService(IAudioCaptureClient) failed: {e}"))?;
            client_nat
                .Start()
                .map_err(|e| format!("IAudioClient::Start failed: {e}"))?;
            return Ok(InitializedCapture {
                client: client_nat,
                capture,
                event: None,
                sample_rate: nat_sr,
                channels: nat_ch,
                sample_fmt: nat_fmt,
            });
        }

        let capture: IAudioCaptureClient = client
            .GetService()
            .map_err(|e| format!("GetService(IAudioCaptureClient) failed: {e}"))?;
        client
            .Start()
            .map_err(|e| format!("IAudioClient::Start failed: {e}"))?;

        Ok(InitializedCapture {
            client,
            capture,
            event: Some(event_guard),
            sample_rate,
            channels,
            sample_fmt,
        })
    }

    pub fn run_capture_loop(
        mode: &str,
        target_pid: Option<u32>,
        stop_flag: Arc<AtomicBool>,
        channel: Channel<InvokeResponseBody>,
    ) -> Result<(), String> {
        let _com = ComGuard::init_mta();

        let cap = unsafe {
            if mode == "process" {
                let pid = target_pid.ok_or_else(|| "Missing target PID for process loopback".to_string())?;
                init_process_capture(pid)?
            } else {
                init_system_capture()?
            }
        };

        let mut ring = [0.0f32; FFT_SIZE];
        let mut write_pos: usize = 0;

        // W3C Web Audio AnalyserNode Blackman window (alpha = 0.16, -58 dB sidelobe attenuation)
        let mut blackman = [0.0f32; FFT_SIZE];
        for (i, w) in blackman.iter_mut().enumerate() {
            let phase = 2.0 * PI * i as f32 / (FFT_SIZE as f32);
            *w = 0.42 - 0.50 * phase.cos() + 0.08 * (2.0 * phase).cos();
        }

        let mut planner = RealFftPlanner::<f32>::new();
        let r2c = planner.plan_fft_forward(FFT_SIZE);
        let mut fft_in = r2c.make_input_vec();
        let mut fft_out = r2c.make_output_vec();
        let mut fft_scratch = r2c.make_scratch_vec();
        let mut smoothed_mag = [0.0f32; SPECTRUM_BINS];
        let mut mono_scratch: Vec<f32> = Vec::with_capacity(2048);

        let mut slow_peak_env: f32 = 0.25;
        let mut agc_gain: f32 = 1.0;

        let mut last_audio_instant = Instant::now() - WATCHDOG_TIMEOUT;
        let mut last_push_instant = Instant::now() - PUSH_INTERVAL;
        let mut latest_rms: f32 = 0.0;
        let mut idle_zero_packets: u32 = 0;
        let mut deep_idle = false;
        let mut packet = vec![0u8; PACKET_LEN];

        let push_sample = |ring: &mut [f32; FFT_SIZE], pos: &mut usize, sample: f32| {
            ring[*pos] = sample;
            *pos = (*pos + 1) & (FFT_SIZE - 1);
        };

        let soft_limit = |x: f32| -> f32 {
            let ax = x.abs();
            if ax <= LIMITER_KNEE {
                x
            } else {
                let headroom = 1.0 - LIMITER_KNEE;
                x.signum() * (LIMITER_KNEE + headroom * ((ax - LIMITER_KNEE) / headroom).tanh())
            }
        };

        while !stop_flag.load(Ordering::Relaxed) {
            if let Some(ref ev) = cap.event {
                let wait_ms = if deep_idle { 100 } else { 12 };
                unsafe {
                    let res = WaitForSingleObject(ev.0, wait_ms);
                    if res != WAIT_OBJECT_0 {
                        // Timed out; watchdog below will feed silence
                    }
                }
            } else {
                let sleep_ms = if deep_idle { 40 } else { 6 };
                std::thread::sleep(Duration::from_millis(sleep_ms));
            }

            if stop_flag.load(Ordering::Relaxed) {
                break;
            }

            // Drain all available WASAPI packets
            let mut got_packet = false;
            unsafe {
                while let Ok(next_frames) = cap.capture.GetNextPacketSize() {
                    if next_frames == 0 {
                        break;
                    }
                    let mut data_ptr: *mut u8 = std::ptr::null_mut();
                    let mut num_frames: u32 = 0;
                    let mut buf_flags: u32 = 0;
                    if cap
                        .capture
                        .GetBuffer(&mut data_ptr, &mut num_frames, &mut buf_flags, None, None)
                        .is_err()
                    {
                        break;
                    }

                    got_packet = true;
                    let is_silent = (buf_flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0;
                    let frames = num_frames as usize;
                    let ch = cap.channels.max(1);

                    mono_scratch.clear();
                    let mut frame_peak = 0.0f32;
                    let mut raw_sq_sum = 0.0f32;

                    if is_silent || data_ptr.is_null() {
                        for _ in 0..frames {
                            push_sample(&mut ring, &mut write_pos, 0.0);
                        }
                    } else {
                        match cap.sample_fmt {
                            SampleFormat::Float32 => {
                                let slice = std::slice::from_raw_parts(
                                    data_ptr as *const f32,
                                    frames * ch,
                                );
                                let inv_ch = 1.0 / ch as f32;
                                for f in 0..frames {
                                    let base = f * ch;
                                    let mut mono = 0.0f32;
                                    for c in 0..ch {
                                        mono += slice[base + c];
                                    }
                                    mono *= inv_ch;
                                    if !mono.is_finite() {
                                        mono = 0.0;
                                    }
                                    let am = mono.abs();
                                    if am > frame_peak {
                                        frame_peak = am;
                                    }
                                    raw_sq_sum += mono * mono;
                                    mono_scratch.push(mono);
                                }
                            }
                            SampleFormat::Pcm16 => {
                                let slice = std::slice::from_raw_parts(
                                    data_ptr as *const i16,
                                    frames * ch,
                                );
                                let inv = 1.0 / (ch as f32 * 32768.0);
                                for f in 0..frames {
                                    let base = f * ch;
                                    let mut mono = 0.0f32;
                                    for c in 0..ch {
                                        mono += slice[base + c] as f32;
                                    }
                                    mono *= inv;
                                    let am = mono.abs();
                                    if am > frame_peak {
                                        frame_peak = am;
                                    }
                                    raw_sq_sum += mono * mono;
                                    mono_scratch.push(mono);
                                }
                            }
                        }

                        // Musical slow Soft AGC: freeze strictly below -60 dBFS to never boost noise floor
                        if frame_peak >= AGC_SILENCE_PEAK && frames > 0 {
                            let dt_pkt =
                                (frames as f32 / cap.sample_rate as f32).clamp(0.001, 0.1);
                            let env_tau = if frame_peak > slow_peak_env {
                                AGC_ATTACK_TAU
                            } else {
                                AGC_RELEASE_TAU
                            };
                            slow_peak_env +=
                                (frame_peak - slow_peak_env) * (1.0 - (-dt_pkt / env_tau).exp());
                            let target_gain = (AGC_TARGET_PEAK / slow_peak_env.max(0.02))
                                .clamp(AGC_MIN_GAIN, AGC_MAX_GAIN);
                            agc_gain += (target_gain - agc_gain)
                                * (1.0 - (-dt_pkt / AGC_GAIN_SMOOTH_TAU).exp());
                        }

                        let mut boosted_sq_sum = 0.0f32;
                        for &mono in &mono_scratch {
                            let boosted = soft_limit(mono * agc_gain);
                            boosted_sq_sum += boosted * boosted;
                            push_sample(&mut ring, &mut write_pos, boosted);
                        }

                        if frames > 0 {
                            let raw_rms = (raw_sq_sum / frames as f32).sqrt();
                            let boosted_rms = (boosted_sq_sum / frames as f32).sqrt();
                            if raw_rms > 1e-5 {
                                last_audio_instant = Instant::now();
                                latest_rms = boosted_rms;
                                idle_zero_packets = 0;
                                deep_idle = false;
                            }
                        }
                    }

                    let _ = cap.capture.ReleaseBuffer(num_frames);
                }
            }

            // Silence watchdog (~38ms timeout prevents frozen mountains when external player pauses)
            let since_audio = last_audio_instant.elapsed();
            let audio_active = since_audio < WATCHDOG_TIMEOUT;
            if audio_active {
                idle_zero_packets = 0;
                deep_idle = false;
            } else if !got_packet && !deep_idle {
                for _ in 0..WATCHDOG_ZERO_SAMPLES {
                    push_sample(&mut ring, &mut write_pos, 0.0);
                }
                latest_rms *= 0.65;
                if latest_rms < 1e-5 {
                    latest_rms = 0.0;
                }
            }

            // Push compact binary spectrum packet (~60-70Hz; skip FFT + IPC completely in deep idle silence)
            let elapsed_push = last_push_instant.elapsed();
            if !deep_idle && elapsed_push >= PUSH_INTERVAL {
                last_push_instant = Instant::now();
                let dt_fft = elapsed_push.as_secs_f32().clamp(0.004, 0.1);
                let steps = dt_fft * 60.0;
                let attack_alpha = 1.0 - ATTACK_SMOOTHING.powf(steps);
                let release_alpha = 1.0 - RELEASE_SMOOTHING.powf(steps);

                // 1) Remove DC offset before applying W3C Blackman window
                let mut sum = 0.0f32;
                for i in 0..FFT_SIZE {
                    let src_idx = (write_pos + i) & (FFT_SIZE - 1);
                    sum += ring[src_idx];
                }
                let mean = sum / (FFT_SIZE as f32);
                for i in 0..FFT_SIZE {
                    let src_idx = (write_pos + i) & (FFT_SIZE - 1);
                    fft_in[i] = (ring[src_idx] - mean) * blackman[i];
                }

                let mut max_smoothed_mag = 0.0f32;
                if r2c
                    .process_with_scratch(&mut fft_in, &mut fft_out, &mut fft_scratch)
                    .is_ok()
                {
                    // W3C Web Audio AnalyserNode parity: 1/N scaling, Blackman window,
                    // asymmetric fast-attack / smooth-release, minDb=-90, maxDb=-6 -> u8[1024]
                    let norm_scale = 1.0 / (FFT_SIZE as f32);
                    for k in 0..SPECTRUM_BINS {
                        let c = fft_out[k];
                        let mag = (c.re * c.re + c.im * c.im).sqrt() * norm_scale;
                        let prev = smoothed_mag[k];
                        let alpha = if mag > prev {
                            attack_alpha
                        } else {
                            release_alpha
                        };
                        let sm = prev + (mag - prev) * alpha;
                        let clamped_sm = if sm < 1e-9 { 0.0 } else { sm };
                        smoothed_mag[k] = clamped_sm;
                        if clamped_sm > max_smoothed_mag {
                            max_smoothed_mag = clamped_sm;
                        }
                        let db = 20.0 * clamped_sm.max(1e-10).log10();
                        let norm = ((db - MIN_DB) / DB_RANGE).clamp(0.0, 1.0);
                        packet[PACKET_HEADER_LEN + k] = (norm * 255.0).round() as u8;
                    }
                }

                let sr_bytes = cap.sample_rate.to_le_bytes();
                packet[0..4].copy_from_slice(&sr_bytes);
                packet[4] = if audio_active { 1 } else { 0 };
                packet[5] = (latest_rms.clamp(0.0, 1.0) * 255.0).round() as u8;
                packet[6] = 0;
                packet[7] = 0;

                if channel
                    .send(InvokeResponseBody::Raw(packet.clone()))
                    .is_err()
                {
                    break;
                }

                if !audio_active && latest_rms == 0.0 && max_smoothed_mag == 0.0 {
                    idle_zero_packets = idle_zero_packets.saturating_add(1);
                    if idle_zero_packets >= IDLE_SILENCE_PACKETS {
                        deep_idle = true;
                    }
                } else {
                    idle_zero_packets = 0;
                }
            }
        }

        unsafe {
            let _ = cap.client.Stop();
        }
        Ok(())
    }
}
