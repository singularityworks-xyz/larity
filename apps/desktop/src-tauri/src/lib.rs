use audio::engine::CaptureMode;
use audio::{AudioCaptureStatus, AudioDevice, VadState};

use tauri::{
    AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder,
    ipc::{Channel, Response},
};

pub mod audio;
mod credentials;
mod meeting_export;
mod notifications;

#[cfg(target_os = "linux")]
fn restrict_webkit_media(app: &tauri::App) -> Result<(), String> {
    use webkit2gtk::{
        PermissionRequestExt, UserMediaPermissionRequest, WebViewExt, glib::object::Cast,
    };
    // Native CPAL and the monitor helper are the only recording paths.
    // Never reuse a previous browser permission to open a second microphone.
    app.get_webview_window(audio::MAIN_WINDOW_LABEL)
        .ok_or("Missing main window")?
        .with_webview(|webview| {
            webview.inner().connect_permission_request(|_, request| {
                if request
                    .downcast_ref::<UserMediaPermissionRequest>()
                    .is_none()
                {
                    return false;
                }
                request.deny();
                true
            });
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn audio_preflight(
    window: tauri::WebviewWindow,
    state: State<'_, audio::AudioState>,
    system: bool,
    play_test_tone: Option<bool>,
) -> Result<bool, String> {
    if window.label() != audio::MAIN_WINDOW_LABEL {
        return Err("Main window required".into());
    }
    let busy = state.capture.try_lock().map_err(|_| "Audio is busy")?;
    if busy.is_some() {
        return Err("Capture is already running".into());
    }
    let app = window.app_handle().clone();
    let play_test_tone = system && play_test_tone.unwrap_or(false);
    let result = tauri::async_runtime::spawn_blocking(move || {
        use std::time::{Duration, Instant};
        let (tx, rx) = std::sync::mpsc::sync_channel(4);
        let sink = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Raw(bytes) = body
                && let Some(signal) = probe_signal(&bytes, system, play_test_tone)
            {
                let _ = tx.try_send(signal);
            }
            Ok(())
        });
        let mode = if play_test_tone {
            CaptureMode::ProbeSystemTone
        } else if system {
            CaptureMode::SystemOnly
        } else {
            CaptureMode::MicrophoneOnly
        };
        let _streams = audio::engine::start_capture(app, None, None, mode, sink)?;
        let _playback = if play_test_tone {
            for _ in 0..4 {
                if rx.try_recv().is_err() {
                    break;
                }
            }
            Some(audio::test_tone::start()?)
        } else {
            None
        };
        let started = Instant::now();
        let deadline = started + Duration::from_secs(3);
        let mut detected = false;
        let mut received = false;
        while Instant::now() < deadline {
            let now = Instant::now();
            if detected && (!play_test_tone || started.elapsed() >= Duration::from_secs(1)) {
                return Ok(true);
            }
            let timeout = deadline.saturating_duration_since(now);
            let timeout = if detected {
                timeout.min(Duration::from_secs(1).saturating_sub(started.elapsed()))
            } else {
                timeout
            };
            match rx.recv_timeout(timeout) {
                Ok(signal) => {
                    received = true;
                    detected |= signal;
                }
                Err(_) => break,
            }
        }
        if received {
            Ok(detected)
        } else {
            Err("No audio frames received. Check permissions and the active device.".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    drop(busy);
    result
}

fn probe_signal(bytes: &[u8], system: bool, play_test_tone: bool) -> Option<bool> {
    const HEADER: usize = audio::mixer::FRAME_HEADER_LEN;
    if bytes.len() != HEADER + 1024 || bytes[0] != (0x80 | u8::from(system)) {
        return None;
    }
    if play_test_tone {
        return Some(audio::test_tone::detected(&bytes[HEADER..]));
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
    assert_eq!(probe_signal(&[], true, false), None);
    assert_eq!(probe_signal(&frame, false, false), None);
    assert_eq!(probe_signal(&frame, true, false), Some(false));
    *frame.last_mut().unwrap() = 128;
    assert_eq!(probe_signal(&frame, true, false), Some(true));
}

#[tauri::command]
async fn audio_capture_list_devices(
    window: tauri::WebviewWindow,
    outputs: Option<bool>,
) -> Result<Vec<AudioDevice>, String> {
    if window.label() != audio::MAIN_WINDOW_LABEL {
        return Err("Main window required".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        if outputs == Some(true) {
            return audio::macos_capture::sources();
        }
        audio::engine::list_devices(outputs.unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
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
        "host-mic" => CaptureMode::MicrophoneOnly,
        "host-system" => CaptureMode::SystemOnly,
        "preview" => CaptureMode::Preview,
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
    let backend = if sys_failed {
        "microphone-only"
    } else {
        handles.sys_backend.unwrap_or("microphone-only")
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

#[tauri::command]
async fn resize_auth_frame(
    window: tauri::WebviewWindow,
    width: u32,
    height: u32,
    capture_anchor: bool,
) -> Result<(), String> {
    if window.label() != "main" || !(360..=1200).contains(&width) || !(460..=800).contains(&height)
    {
        return Err("Invalid authentication window bounds".into());
    }
    #[cfg(target_os = "macos")]
    {
        static AUTH_ANCHOR: std::sync::Mutex<(f64, f64)> = std::sync::Mutex::new((0.0, 0.0));
        let (finished, result) = tokio::sync::oneshot::channel();
        let main = window.clone();
        window
            .run_on_main_thread(move || {
                let result = main.ns_window().map(|handle| {
                    // Tauri owns the NSWindow, and AppKit frame reads and writes run on its main thread.
                    let native = unsafe { &*handle.cast::<objc2_app_kit::NSWindow>() };
                    let mut frame = native.frame();
                    let width = f64::from(width);
                    let height = f64::from(height);
                    let mut anchor = AUTH_ANCHOR
                        .lock()
                        .unwrap_or_else(|error| error.into_inner());
                    if capture_anchor {
                        *anchor = (
                            frame.origin.x + frame.size.width / 2.0,
                            frame.origin.y + frame.size.height,
                        );
                    }
                    frame.origin.x = anchor.0 - width / 2.0;
                    frame.origin.y = anchor.1 - height;
                    frame.size.width = width;
                    frame.size.height = height;
                    if let Some(screen) = native.screen() {
                        let visible = screen.visibleFrame();
                        frame.origin.y = frame.origin.y.max(visible.origin.y);
                        let right_edge = visible.origin.x + visible.size.width - width;
                        frame.origin.x = frame.origin.x.min(right_edge).max(visible.origin.x);
                    }
                    native.setFrame_display(frame, true);
                });
                let _ = finished.send(result);
            })
            .map_err(|error| error.to_string())?;
        result
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = capture_anchor;
        window
            .set_size(tauri::LogicalSize::new(width, height))
            .map_err(|error| error.to_string())
    }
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
            app.manage(meeting_export::TranscriptExports::default());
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
                restrict_webkit_media(app)?;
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
                window
                    .state::<meeting_export::TranscriptExports>()
                    .cancel_all();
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
            meeting_export::export_meeting,
            meeting_export::write_transcript_export,
            resize_auth_frame,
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
