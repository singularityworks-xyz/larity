use audio::engine::CaptureMode;
use audio::{AudioCaptureStatus, AudioDevice, VadState};

use tauri::{
    AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder,
    ipc::{Channel, Response},
};

pub mod audio;
mod credentials;
mod notifications;

#[cfg(target_os = "linux")]
mod linux_media_permission {
    use serde::{Deserialize, Serialize};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::Mutex;
    use tauri::{AppHandle, Manager};
    use webkit2gtk::glib::object::Cast;
    use webkit2gtk::{
        PermissionRequest, PermissionRequestExt, UserMediaPermissionRequest,
        UserMediaPermissionRequestExt, WebViewExt,
    };

    const DECISION_FILE_NAME: &str = "linux_media_permission.json";

    #[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "snake_case")]
    pub enum Decision {
        Allow,
        Deny,
    }

    #[derive(Debug, Serialize, Deserialize)]
    struct DecisionFile {
        decision: Decision,
    }

    pub struct PermissionStore {
        path: PathBuf,
        decision: Mutex<Option<Decision>>,
    }

    impl PermissionStore {
        pub fn new(path: PathBuf) -> Self {
            let decision = Self::load_from_disk(&path);
            Self {
                path,
                decision: Mutex::new(decision),
            }
        }

        pub fn get(&self) -> Option<Decision> {
            self.decision.lock().ok().and_then(|value| *value)
        }

        pub fn set(&self, decision: Decision) -> Result<(), String> {
            {
                let mut guard = self
                    .decision
                    .lock()
                    .map_err(|_| "Failed to lock media permission state".to_string())?;
                *guard = Some(decision);
            }
            self.persist(Some(decision))
        }

        pub fn reset(&self) -> Result<(), String> {
            {
                let mut guard = self
                    .decision
                    .lock()
                    .map_err(|_| "Failed to lock media permission state".to_string())?;
                *guard = None;
            }
            self.persist(None)
        }

        fn load_from_disk(path: &PathBuf) -> Option<Decision> {
            let raw = fs::read_to_string(path).ok()?;
            let parsed = serde_json::from_str::<DecisionFile>(&raw).ok()?;
            Some(parsed.decision)
        }

        fn persist(&self, decision: Option<Decision>) -> Result<(), String> {
            if let Some(parent) = self.path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }

            match decision {
                Some(value) => {
                    let payload = DecisionFile { decision: value };
                    let raw = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
                    fs::write(&self.path, raw).map_err(|e| e.to_string())
                }
                None => {
                    if self.path.exists() {
                        fs::remove_file(&self.path).map_err(|e| e.to_string())?;
                    }
                    Ok(())
                }
            }
        }
    }

    fn prompt_user_for_media_permission() -> Decision {
        let allow = rfd::MessageDialog::new()
            .set_title("Microphone Permission")
            .set_description(
                "Allow microphone access for VAD correlation?\n\nIf denied, your speech may be treated as EXTERNAL instead of TEAM MEMBER.",
            )
            .set_buttons(rfd::MessageButtons::YesNo)
            .set_level(rfd::MessageLevel::Info)
            .show();
        if matches!(
            allow,
            rfd::MessageDialogResult::Yes | rfd::MessageDialogResult::Ok
        ) {
            Decision::Allow
        } else {
            Decision::Deny
        }
    }

    pub fn configure_permission_handler(app: &tauri::App) -> Result<(), String> {
        let path_resolver = app.path();
        let config_dir = path_resolver
            .app_config_dir()
            .map_err(|e| format!("Failed to get app config directory: {e}"))?;
        let store_path = config_dir.join(DECISION_FILE_NAME);
        app.manage(PermissionStore::new(store_path));

        let window = app
            .get_webview_window("main")
            .ok_or("Main window not found".to_string())?;
        let app_handle = app.handle().clone();

        window
            .with_webview(move |webview| {
                let wv = webview.inner();
                let app_handle = app_handle.clone();

                wv.connect_permission_request(move |_view, request: &PermissionRequest| {
                    let Some(media_request) = request.downcast_ref::<UserMediaPermissionRequest>()
                    else {
                        return false;
                    };
                    if media_request.is_for_video_device() {
                        request.deny();
                        return true;
                    }
                    if !media_request.is_for_audio_device() {
                        return false;
                    }

                    let Some(store) = app_handle.try_state::<PermissionStore>() else {
                        request.deny();
                        return true;
                    };

                    if let Some(decision) = store.get() {
                        match decision {
                            Decision::Allow => request.allow(),
                            Decision::Deny => request.deny(),
                        }
                        return true;
                    }

                    let decision = prompt_user_for_media_permission();
                    if let Err(error) = store.set(decision) {
                        eprintln!("Failed to persist media permission decision: {error}");
                    }

                    match decision {
                        Decision::Allow => request.allow(),
                        Decision::Deny => request.deny(),
                    }
                    true
                });
            })
            .map_err(|e| e.to_string())?;

        Ok(())
    }

    pub fn linux_media_permission_get_decision(app: AppHandle) -> Result<String, String> {
        let Some(store) = app.try_state::<PermissionStore>() else {
            return Ok("unset".to_string());
        };
        Ok(match store.get() {
            Some(Decision::Allow) => "allow".to_string(),
            Some(Decision::Deny) => "deny".to_string(),
            None => "unset".to_string(),
        })
    }

    pub fn linux_media_permission_reset(app: AppHandle) -> Result<(), String> {
        let Some(store) = app.try_state::<PermissionStore>() else {
            return Ok(());
        };
        store.reset()
    }

    pub fn linux_media_permission_ensure_prompt(app: AppHandle) -> Result<String, String> {
        let Some(store) = app.try_state::<PermissionStore>() else {
            return Ok("deny".to_string());
        };
        if let Some(decision) = store.get() {
            return Ok(match decision {
                Decision::Allow => "allow".to_string(),
                Decision::Deny => "deny".to_string(),
            });
        }
        let decision = prompt_user_for_media_permission();
        store.set(decision)?;
        Ok(match decision {
            Decision::Allow => "allow".to_string(),
            Decision::Deny => "deny".to_string(),
        })
    }
}

// Keep preflight audio inside the native process. Each probe opens exactly
// one source and releases its streams before returning the result.
#[tauri::command]
async fn audio_preflight(
    window: tauri::WebviewWindow,
    state: State<'_, audio::AudioState>,
    system: bool,
) -> Result<bool, String> {
    if window.label() != audio::MAIN_WINDOW_LABEL {
        return Err("Main window required".into());
    }
    let busy = state.capture.try_lock().map_err(|_| "Audio is busy")?;
    if busy.is_some() {
        return Err("Capture is already running".into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        use std::time::{Duration, Instant};
        let (tx, rx) = std::sync::mpsc::sync_channel(4);
        let sink = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Raw(bytes) = body
                && let Some(signal) = probe_signal(&bytes, system)
            {
                let _ = tx.try_send(signal);
            }
            Ok(())
        });
        let mode = if system {
            CaptureMode::ProbeSystem
        } else {
            CaptureMode::ProbeMicrophone
        };
        let _streams = audio::engine::start_capture(app, None, None, mode, sink)?;
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut received = false;
        while Instant::now() < deadline {
            match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(true) => return Ok(true),
                Ok(false) => received = true,
                Err(_) => break,
            }
        }
        if received {
            Ok(false)
        } else {
            Err("No audio frames received. Check permissions and the active device.".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn probe_signal(bytes: &[u8], system: bool) -> Option<bool> {
    const HEADER: usize = audio::mixer::FRAME_HEADER_LEN;
    if bytes.len() != HEADER + 1024 || bytes[0] != (0x80 | u8::from(system)) {
        return None;
    }
    Some(
        bytes[HEADER..]
            .as_chunks::<2>()
            .0
            .iter()
            .any(|pair| i16::from_le_bytes(*pair).unsigned_abs() > 32),
    )
}

#[test]
fn preflight_distinguishes_missing_silent_and_active_sources() {
    let mut frame = vec![0; audio::mixer::FRAME_HEADER_LEN + 1024];
    frame[0] = 0x81;
    assert_eq!(probe_signal(&[], true), None);
    assert_eq!(probe_signal(&frame, false), None);
    assert_eq!(probe_signal(&frame, true), Some(false));
    *frame.last_mut().unwrap() = 128;
    assert_eq!(probe_signal(&frame, true), Some(true));
}

#[tauri::command]
fn audio_capture_list_devices(outputs: Option<bool>) -> Result<Vec<AudioDevice>, String> {
    audio::engine::list_devices(outputs.unwrap_or_default())
}

#[tauri::command]
async fn audio_capture_start(
    window: tauri::WebviewWindow,
    state: State<'_, audio::AudioState>,
    owner: String,
    mic_device_id: Option<String>,
    sys_device_id: Option<String>,
    role: String,
    on_audio: Channel<Response>,
) -> Result<(), String> {
    if window.label() != audio::MAIN_WINDOW_LABEL || owner.is_empty() {
        return Err("Main window capture owner required".into());
    }
    let mut active = state.capture.lock().await;
    if active.is_some() {
        return Err("Capture is already running".into());
    }
    let app = window.app_handle().clone();
    let mode = match role.as_str() {
        "host" => CaptureMode::Host,
        "participant" => CaptureMode::Participant,
        _ => return Err("Invalid capture role".into()),
    };
    let handles = tauri::async_runtime::spawn_blocking(move || {
        audio::engine::start_capture(app, mic_device_id, sys_device_id, mode, on_audio)
    })
    .await
    .map_err(|e| e.to_string())??;
    *active = Some(audio::Capture { owner, handles });
    Ok(())
}

#[derive(Default, serde::Serialize)]
struct CaptureEnd {
    sent: usize,
    incomplete: bool,
}

#[tauri::command]
async fn audio_capture_stop(
    state: State<'_, audio::AudioState>,
    owner: String,
) -> Result<CaptureEnd, String> {
    let mut active = state.capture.lock().await;
    let Some(capture) = active.as_ref() else {
        return Ok(CaptureEnd::default());
    };
    if capture.owner != owner {
        return Err("Another session owns capture".into());
    }
    // Serialize restarts until both device workers and the ordered IPC forwarder finish.
    let mut handles = active.take().expect("checked capture").handles;
    let rings = [&handles._mic_worker, &handles._sys_worker]
        .map(|worker| worker.as_ref().map(|w| w.ring.clone()));
    let drops = handles._mixer.as_ref().map(|m| m.dropped_handle());
    let interrupted = handles
        .mic_failed
        .load(std::sync::atomic::Ordering::Acquire)
        || handles
            .sys_failed
            .load(std::sync::atomic::Ordering::Acquire);
    let completion = handles._mixer.as_ref().and_then(|m| m.take_completion());
    if let Some(task) = handles.sys_task.take() {
        task.abort();
        let _ = task.await;
    }
    tauri::async_runtime::spawn_blocking(move || drop(handles))
        .await
        .map_err(|e| e.to_string())?;
    let sent = match completion {
        Some(task) => task.await.map_err(|e| e.to_string())??,
        None => 0,
    };
    let incomplete = interrupted
        || rings.iter().flatten().any(|r| r.dropped() > 0)
        || drops.is_some_and(|d| d.load(std::sync::atomic::Ordering::Relaxed) > 0);
    Ok(CaptureEnd { sent, incomplete })
}

#[tauri::command]
async fn audio_capture_status(
    state: State<'_, audio::AudioState>,
) -> Result<AudioCaptureStatus, String> {
    let active = state.capture.lock().await;
    let Some(capture) = active.as_ref() else {
        return Ok(AudioCaptureStatus {
            active: false,
            backend: "idle".into(),
            error: None,
            mixer_drops: 0,
            queue_depth: 0,
            last_frame_ms: [None; 2],
            lost_samples: [0; 2],
        });
    };
    let handles = &capture.handles;
    let mic_failed = handles
        .mic_failed
        .load(std::sync::atomic::Ordering::Acquire);
    let sys_failed = handles
        .sys_failed
        .load(std::sync::atomic::Ordering::Acquire);
    let backend = if handles._mixer.is_none() || handles.sys_error.is_some() || sys_failed {
        "microphone-only"
    } else if cfg!(target_os = "windows") {
        "wasapi"
    } else if cfg!(target_os = "macos") {
        "screencapturekit"
    } else {
        "monitor"
    };
    let (queue_depth, last_frame_ms) = handles
        ._mixer
        .as_ref()
        .map(|m| m.metrics())
        .unwrap_or_default();
    let lost_samples = [&handles._mic_worker, &handles._sys_worker]
        .map(|worker| worker.as_ref().map_or(0, |w| w.ring.dropped()));
    Ok(AudioCaptureStatus {
        queue_depth,
        last_frame_ms,
        lost_samples,
        active: true,
        backend: backend.into(),
        error: if lost_samples.iter().any(|&n| n > 0) {
            Some("Audio samples lost. Recording may contain gaps.".into())
        } else if mic_failed {
            Some("Microphone interrupted. Stop capture, select an input and restart.".into())
        } else if sys_failed {
            Some("System audio interrupted. Check your output device and restart capture.".into())
        } else {
            handles
                .sys_error
                .as_ref()
                .map(|message| format!("Microphone only. System audio unavailable: {message}"))
        },
        mixer_drops: handles._mixer.as_ref().map_or(0, |m| m.dropped_count()),
    })
}

#[tauri::command]
fn focus_meeting_panel(app: AppHandle) -> Result<(), String> {
    let main = app
        .get_webview_window(audio::MAIN_WINDOW_LABEL)
        .ok_or("Meeting panel unavailable")?;
    main.show().map_err(|e| e.to_string())?;
    main.unminimize().map_err(|e| e.to_string())?;
    main.set_focus().map_err(|e| e.to_string())
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct OverlaySnapshot {
    session_id: String,
    client_name: String,
    meeting_title: String,
    user_id: String,
    role: String,
    started_at: u64,
}
type OverlayState = std::sync::Mutex<Option<OverlaySnapshot>>;

#[tauri::command]
fn overlay_snapshot(
    window: tauri::WebviewWindow,
    state: State<'_, OverlayState>,
) -> Result<OverlaySnapshot, String> {
    if window.label() != audio::OVERLAY_WINDOW_LABEL {
        return Err("Overlay required".into());
    }
    state
        .lock()
        .map_err(|_| "Overlay busy")?
        .clone()
        .ok_or_else(|| "Meeting unavailable".into())
}

#[tauri::command]
async fn create_overlay_window(
    window: tauri::WebviewWindow,
    params: OverlaySnapshot,
    state: State<'_, OverlayState>,
) -> Result<(), String> {
    if window.label() != audio::MAIN_WINDOW_LABEL || params.session_id.is_empty() {
        return Err("Main meeting window required".into());
    }
    let app = window.app_handle().clone();
    if app
        .get_webview_window(audio::OVERLAY_WINDOW_LABEL)
        .is_some()
    {
        return Err("Overlay already open".into());
    }
    *state.lock().map_err(|_| "Overlay busy")? = Some(params);
    // Start hidden: show only after the page has painted to avoid white flash.
    // On Windows, WebView2's .build() must NOT be called from a sync command
    // handler — it blocks the IPC thread causing a deadlock → blank window.
    // Making the command `async` moves it off the IPC thread, fixing this.
    // on_page_load is a *builder* method in Tauri 2.x (not a window method).
    let _window = WebviewWindowBuilder::new(
        &app,
        "meeting-overlay",
        WebviewUrl::App("overlay.html".into()),
    )
    .title("Larity Meeting")
    .inner_size(376.0, 480.0)
    .min_inner_size(320.0, 360.0)
    .max_inner_size(420.0, 540.0)
    .decorations(false)
    .always_on_top(true)
    .resizable(true)
    .transparent(true)
    .focused(false)
    .visible(false)
    .on_page_load(|win, payload| {
        use tauri::webview::PageLoadEvent;
        if payload.event() == PageLoadEvent::Finished {
            let _ = win.show();
        }
    })
    .build()
    .map_err(|e| e.to_string())?;

    #[cfg(target_os = "macos")]
    let _ = window_vibrancy::apply_vibrancy(
        &_window,
        window_vibrancy::NSVisualEffectMaterial::HudWindow,
        None,
        None,
    );

    #[cfg(target_os = "windows")]
    let _ = window_vibrancy::apply_blur(&_window, Some((18, 18, 18, 125)));

    Ok(())
}

#[tauri::command]
async fn vad_start(
    window: tauri::WebviewWindow,
    owner: String,
    state: State<'_, VadState>,
) -> Result<(), String> {
    if window.label() != audio::MAIN_WINDOW_LABEL || owner.is_empty() {
        return Err("Main window owner required".into());
    }
    let mut active = state.vad_tx.lock().await;
    if active.is_some() {
        return Err("Voice detection busy".into());
    }
    let app = window.app_handle().clone();
    let amplitude = state.amplitude_listeners.clone();
    let vad_tx = audio::vad::spawn_vad_task(app, amplitude).map_err(|e| e.to_string())?;
    *active = Some((owner, vad_tx));
    Ok(())
}

#[tauri::command]
async fn vad_stop(owner: String, state: State<'_, VadState>) -> Result<(), String> {
    let mut active = state.vad_tx.lock().await;
    if active.as_ref().is_some_and(|(id, _)| id == &owner) {
        *active = None;
    }
    Ok(())
}

/// Register or release one amplitude listener (P4.4). Overlay visualizers
/// call with `true` on mount / `false` on unmount; `VadManager` pairs the
/// same calls around its `onAmplitude` subscription. Refcounted server-side
/// so the two consumers cannot disable each other. Returns the live count.
#[tauri::command]
fn vad_set_amplitude_listener(state: State<'_, VadState>, enabled: bool) -> Result<usize, String> {
    Ok(if enabled {
        state.amplitude_listeners.acquire()
    } else {
        state.amplitude_listeners.release()
    })
}

#[cfg(target_os = "linux")]
#[tauri::command]
fn linux_media_permission_get_decision(app: AppHandle) -> Result<String, String> {
    linux_media_permission::linux_media_permission_get_decision(app)
}

#[cfg(target_os = "linux")]
#[tauri::command]
fn linux_media_permission_reset(app: AppHandle) -> Result<(), String> {
    linux_media_permission::linux_media_permission_reset(app)
}

#[cfg(target_os = "linux")]
#[tauri::command]
fn linux_media_permission_ensure_prompt(app: AppHandle) -> Result<String, String> {
    linux_media_permission::linux_media_permission_ensure_prompt(app)
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
fn linux_media_permission_get_decision() -> Result<String, String> {
    Ok("unsupported".to_string())
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
fn linux_media_permission_reset() -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
fn linux_media_permission_ensure_prompt() -> Result<String, String> {
    Ok("allow".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_http::init())
        .setup(|app| {
            app.manage(notifications::Notifications::default());
            app.manage(OverlayState::default());
            app.manage(audio::AudioState::default());
            app.manage(audio::VadState::default());
            #[cfg(any(target_os = "linux", all(debug_assertions, target_os = "windows")))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(error) = app.deep_link().register_all() {
                    eprintln!("Cannot register desktop links: {error}");
                }
            }
            #[cfg(target_os = "linux")]
            {
                linux_media_permission::configure_permission_handler(app)?;
            }
            Ok(())
        })
        .plugin(tauri_plugin_opener::init())
        .on_window_event(|window, event| {
            if window.label() == audio::OVERLAY_WINDOW_LABEL
                && matches!(event, tauri::WindowEvent::Destroyed)
                && let Ok(mut state) = window.state::<OverlayState>().lock()
            {
                *state = None;
            }

            if window.label() == audio::MAIN_WINDOW_LABEL
                && matches!(event, tauri::WindowEvent::Destroyed)
            {
                let app = window.app_handle().clone();
                tauri::async_runtime::spawn(async move {
                    let capture = app.state::<audio::AudioState>().capture.lock().await.take();
                    tauri::async_runtime::spawn_blocking(move || drop(capture));
                    if let Some(overlay) = app.get_webview_window(audio::OVERLAY_WINDOW_LABEL) {
                        let _ = overlay.close();
                    }
                });
            }
        })
        .invoke_handler(tauri::generate_handler![
            audio_preflight,
            create_overlay_window,
            focus_meeting_panel,
            credentials::session_credential,
            notifications::notifications_start,
            notifications::notifications_stop,
            audio_capture_list_devices,
            audio_capture_start,
            audio_capture_stop,
            audio_capture_status,
            overlay_snapshot,
            vad_start,
            vad_stop,
            vad_set_amplitude_listener,
            linux_media_permission_get_decision,
            linux_media_permission_reset,
            linux_media_permission_ensure_prompt,
        ])
        .build(tauri::generate_context!())
        .expect("error building tauri application")
        .run(|_app, _event| {
            // Route a menu/Dock quit through the same close request as Cmd-W.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::ExitRequested {
                api, code: None, ..
            } = _event
                && let Some(main) = _app.get_webview_window(audio::MAIN_WINDOW_LABEL)
            {
                api.prevent_exit();
                let _ = main.close();
            }
        });
}
