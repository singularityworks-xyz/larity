use crate::audio::AudioDevice;
use crate::audio::VadState;
use crate::audio::amplitude::{AmplitudeListeners, should_emit_amplitude};
use crate::audio::mixer::{AudioMixer, MixerMessage, SourceType};
use crate::audio::processor::AudioProcessor;
use crate::audio::ring::SpscRing;
use cpal::Stream;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Emitter, Manager};

const RING_CAPACITY: usize = 65536;
const WORK_QUANTUM: usize = 8192;

const CPAL_BUFFER_FRAMES: u32 = 512;

fn short_hash(s: &str) -> String {
    let mut hasher = DefaultHasher::new();
    s.hash(&mut hasher);
    format!("{:08x}", hasher.finish() as u32)
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

// 512 samples per frame at 16 kHz. Anchor once so backlog and wall clock
// adjustments cannot compress or reverse the per-source timeline.
#[derive(Default)]
pub(super) struct FrameClock(Option<u64>);
impl FrameClock {
    pub(super) fn next(&mut self, received_ms: u64) -> u64 {
        let ts = self.0.unwrap_or(received_ms);
        self.0 = Some(ts + 32);
        ts
    }
}
#[test]
fn frame_clock_ignores_backlog_and_clock_changes_for_four_hours() {
    let mut clock = FrameClock::default();
    for i in 0..450_000 {
        assert_eq!(clock.next(if i % 2 == 0 { 1000 } else { 0 }), 1000 + i * 32);
    }
}

pub struct StreamWorker {
    pub ring: Arc<SpscRing>,
    join: Option<std::thread::JoinHandle<()>>,
    running: Arc<AtomicBool>,
}

struct WorkerParams {
    preview: Option<Channel<Response>>,
    amplitude: AmplitudeListeners,
    app: AppHandle,
    is_mic: bool,
    mixer: Option<Arc<AudioMixer>>,
    name: &'static str,
    processor: AudioProcessor,
    ring: Arc<SpscRing>,
    running: Arc<AtomicBool>,
    source: SourceType,
}

impl StreamWorker {
    fn thread_handle(&self) -> std::thread::Thread {
        self.join
            .as_ref()
            .expect("worker thread handle")
            .thread()
            .clone()
    }

    fn spawn(params: WorkerParams) -> Self {
        let WorkerParams {
            preview,
            amplitude,
            app,
            is_mic,
            mixer,
            name,
            processor,
            ring,
            running,
            source,
        } = params;
        let running_clone = running.clone();
        let metrics = ring.clone();
        let join = std::thread::Builder::new()
            .name(name.to_string())
            .spawn(move || {
                run_capture_worker(
                    ring,
                    running_clone,
                    processor,
                    app,
                    mixer,
                    source,
                    is_mic,
                    preview,
                    amplitude,
                );
            })
            .expect("capture worker thread");
        Self {
            ring: metrics,
            join: Some(join),
            running,
        }
    }
}

impl Drop for StreamWorker {
    fn drop(&mut self) {
        self.running.store(false, Ordering::Release);
        if let Some(join) = self.join.take() {
            join.thread().unpark();
            let _ = join.join();
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_capture_worker(
    ring: Arc<SpscRing>,
    running: Arc<AtomicBool>,
    mut processor: AudioProcessor,
    app: AppHandle,
    mixer: Option<Arc<AudioMixer>>,
    source: SourceType,
    is_mic: bool,
    preview: Option<Channel<Response>>,
    amplitude: AmplitudeListeners,
) {
    let mut work = vec![0.0f32; WORK_QUANTUM];
    let mut frames: Vec<Vec<i16>> = Vec::new();
    let mut clock = FrameClock::default();
    let mut last_display_amp: f32 = 0.0;
    let mut last_amp_emit_ms: u64 = 0;

    loop {
        let n = ring.pop(&mut work);
        if n == 0 {
            if !running.load(Ordering::Acquire) {
                break;
            }
            std::thread::park();
            continue;
        }

        processor.process_into(&work[..n], &mut frames);
        for chunk in frames.drain(..) {
            let ts = clock.next(now_ms());

            if is_mic {
                let sum_sq: f32 = chunk
                    .iter()
                    .map(|&x| {
                        let f = x as f32 / i16::MAX as f32;
                        f * f
                    })
                    .sum();
                let rms = (sum_sq / chunk.len() as f32).sqrt();
                // Preview owns a private channel. No samples reach VAD, the mixer or the overlay.
                if let Some(levels) = &preview {
                    if ts.saturating_sub(last_amp_emit_ms) >= 48 {
                        last_amp_emit_ms = ts;
                        let _ = levels.send(Response::new(rms.to_le_bytes().to_vec()));
                    }
                    continue;
                }
                if let Some(vad_state) = app.try_state::<VadState>()
                    && let Ok(guard) = vad_state.vad_tx.try_lock()
                    && let Some((_, vad_tx)) = &*guard
                {
                    vad_tx.send(chunk.clone());
                }

                let display_amp = (rms * 2.5).min(1.0);

                // P4.4: ≤15 Hz, overlay window only (the sole consumer),
                // and only while a listener is registered. The delta check
                // stays — most chunks change nothing worth emitting.
                if ((display_amp - last_display_amp).abs() > 0.015
                    || (display_amp == 0.0 && last_display_amp != 0.0))
                    && should_emit_amplitude(&amplitude, last_amp_emit_ms, ts)
                {
                    last_display_amp = display_amp;
                    last_amp_emit_ms = ts;
                    let _ = app.emit_to(
                        crate::audio::OVERLAY_WINDOW_LABEL,
                        "raw-mic-amplitude",
                        display_amp,
                    );
                }
            }

            if let Some(m) = &mixer {
                m.send(MixerMessage {
                    source,
                    timestamp_ms: ts,
                    samples: chunk,
                });
            }
        }

        if !running.load(Ordering::Acquire) && ring.is_empty() {
            break;
        }
    }

    if let Some(mixer) = mixer {
        processor.finish(&mut frames);
        for samples in frames {
            mixer.send(MixerMessage {
                source,
                timestamp_ms: clock.next(now_ms()),
                samples,
            });
        }
    }
    let dropped = ring.dropped();
    if dropped > 0 {
        eprintln!("capture worker exit: ring dropped {dropped} samples (worker behind)");
    }
}

pub struct CaptureHandles {
    #[cfg(target_os = "macos")]
    pub mac_capture: Option<super::macos_capture::SystemCapture>,
    pub _mic_stream: Option<Stream>,
    pub _sys_stream: Option<Stream>,
    pub _mic_worker: Option<StreamWorker>,
    pub _sys_worker: Option<StreamWorker>,
    pub sys_task: Option<tauri::async_runtime::JoinHandle<()>>,
    pub sys_backend: Option<&'static str>,
    pub sys_error: Option<String>,
    pub mic_failed: Arc<AtomicBool>,
    pub sys_failed: Arc<AtomicBool>,
    pub _mixer: Option<Arc<AudioMixer>>,
}

impl Drop for CaptureHandles {
    fn drop(&mut self) {
        if let Some(task) = self.sys_task.take() {
            task.abort();
        }
    }
}

pub fn list_devices(outputs: bool) -> Result<Vec<AudioDevice>, String> {
    let host = cpal::default_host();
    if outputs && !cfg!(target_os = "windows") {
        return Ok(vec![]);
    }
    let devices = if outputs {
        host.output_devices()
    } else {
        host.input_devices()
    }
    .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    let default_id = if outputs {
        host.default_output_device()
    } else {
        host.default_input_device()
    }
    .and_then(|d| d.id().ok())
    .map(|id| id.to_string());

    for device in devices {
        if let (Ok(desc), Ok(dev_id)) = (device.description(), device.id()) {
            let name = desc.name().to_string();
            let id = dev_id.to_string();
            let is_default = Some(&id) == default_id.as_ref();
            result.push(AudioDevice {
                id,
                name,
                is_default,
            });
        }
    }

    Ok(result)
}

/// Build an f32 input stream with a small fixed device buffer (P4.6),
/// falling back to the device default when the backend rejects the size
/// (e.g. WASAPI shared mode only accepts the device period). The cpal
/// callbacks stay RT-safe: ring push + unpark only.
fn build_f32_input_stream(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    ring: &Arc<SpscRing>,
    unpark: &std::thread::Thread,
    failed: &Arc<AtomicBool>,
) -> Result<Stream, String> {
    let attempt = |cfg: &cpal::StreamConfig, ring: Arc<SpscRing>, unpark: std::thread::Thread| {
        let failed = failed.clone();
        device.build_input_stream(
            cfg,
            move |data: &[f32], _: &cpal::InputCallbackInfo| {
                ring.push(data);
                unpark.unpark();
            },
            move |_| failed.store(true, Ordering::Release),
            None,
        )
    };
    let mut small = config.clone();
    small.buffer_size = cpal::BufferSize::Fixed(CPAL_BUFFER_FRAMES);
    attempt(&small, ring.clone(), unpark.clone()).or_else(|first_err| {
        eprintln!(
            "cpal fixed {CPAL_BUFFER_FRAMES}-frame buffer rejected ({first_err}); using device default"
        );
        attempt(config, ring.clone(), unpark.clone()).map_err(|e| e.to_string())
    })
}

/// Same as `build_f32_input_stream` for integer and Float64 devices, converting to f32 in a
/// callback-local scratch buffer (allocated once per attempt, outside the
/// RT path).
fn build_converted_input_stream<T: cpal::SizedSample>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    ring: &Arc<SpscRing>,
    unpark: &std::thread::Thread,
    failed: &Arc<AtomicBool>,
) -> Result<Stream, String>
where
    f32: cpal::FromSample<T>,
{
    let attempt = |cfg: &cpal::StreamConfig, ring: Arc<SpscRing>, unpark: std::thread::Thread| {
        let channels = cfg.channels as usize;
        let mut conv = vec![0.0f32; WORK_QUANTUM - WORK_QUANTUM % channels];
        let failed = failed.clone();
        device.build_input_stream(
            cfg,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                for piece in data.chunks(conv.len()) {
                    for (d, s) in conv[..piece.len()].iter_mut().zip(piece.iter()) {
                        *d = s.to_sample::<f32>();
                    }
                    ring.push(&conv[..piece.len()]);
                }
                unpark.unpark();
            },
            move |_| failed.store(true, Ordering::Release),
            None,
        )
    };
    let mut small = config.clone();
    small.buffer_size = cpal::BufferSize::Fixed(CPAL_BUFFER_FRAMES);
    attempt(&small, ring.clone(), unpark.clone()).or_else(|first_err| {
        eprintln!(
            "cpal fixed {CPAL_BUFFER_FRAMES}-frame buffer rejected ({first_err}); using device default"
        );
        attempt(config, ring.clone(), unpark.clone()).map_err(|e| e.to_string())
    })
}

fn build_pcm_stream(
    format: cpal::SampleFormat,
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    ring: &Arc<SpscRing>,
    unpark: &std::thread::Thread,
    failed: &Arc<AtomicBool>,
) -> Result<Stream, String> {
    use cpal::SampleFormat as Pcm;
    let build = match format {
        Pcm::F32 => build_f32_input_stream,
        Pcm::F64 => build_converted_input_stream::<f64>,
        Pcm::I16 => build_converted_input_stream::<i16>,
        Pcm::U16 => build_converted_input_stream::<u16>,
        Pcm::I24 => build_converted_input_stream::<cpal::I24>,
        Pcm::I32 => build_converted_input_stream::<i32>,
        _ => return Err(format!("Unsupported audio format: {format}")),
    };
    build(device, config, ring, unpark, failed)
}

#[derive(Clone, Copy, PartialEq)]
pub enum CaptureMode {
    Host,
    Participant,
    Preview,
    MicrophoneOnly,
    SystemOnly,
    ProbeSystemTone,
}

pub fn start_capture(
    app: AppHandle,
    mic_device_id: Option<String>,
    sys_device_id: Option<String>,
    mode: CaptureMode,
    on_audio_frame: Channel<Response>,
) -> Result<CaptureHandles, String> {
    let host = cpal::default_host();

    let (mixer, preview) = match mode {
        CaptureMode::Participant => (None, None),
        CaptureMode::Preview => (None, Some(on_audio_frame)),
        _ => (Some(Arc::new(AudioMixer::new(on_audio_frame))), None),
    };

    let mic_failed = Arc::new(AtomicBool::new(false));
    let sys_failed = Arc::new(AtomicBool::new(false));

    // P4.4: the worker emits amplitude only while a JS listener is
    // registered (overlay visualizers / VadManager).
    let amplitude = app
        .try_state::<VadState>()
        .map(|state| state.amplitude_listeners.clone())
        .unwrap_or_default();
    let (mic_stream, mic_worker) =
        if matches!(mode, CaptureMode::SystemOnly | CaptureMode::ProbeSystemTone) {
            (None, None)
        } else {
            let mic_device = if let Some(id) = mic_device_id {
                let devices = host.input_devices().map_err(|e| e.to_string())?;
                let mut found = None;
                for d in devices {
                    if d.id()
                        .map(|did| did.to_string())
                        .map_err(|e| e.to_string())?
                        == id
                    {
                        found = Some(d);
                        break;
                    }
                }
                found.ok_or("Selected microphone unavailable. Choose another input.")?
            } else {
                host.default_input_device()
                    .ok_or("No default input device available")?
            };

            let mic_id = mic_device
                .id()
                .map(|id| id.to_string())
                .map_err(|e| e.to_string())?;
            println!("Using Mic device (hash): {}", short_hash(&mic_id));
            let mic_config = mic_device
                .default_input_config()
                .map_err(|e| e.to_string())?;

            let mic_format = mic_config.sample_format();
            let mic_config: cpal::StreamConfig = mic_config.into();

            let mic_processor = AudioProcessor::new(
                mic_config.sample_rate as usize,
                mic_config.channels as usize,
            );

            let mic_ring = Arc::new(SpscRing::interleaved(
                RING_CAPACITY,
                mic_config.channels as usize,
            ));
            let mic_running = Arc::new(AtomicBool::new(true));
            let mic_worker = StreamWorker::spawn(WorkerParams {
                amplitude: amplitude.clone(),
                app: app.clone(),
                is_mic: true,
                preview,
                mixer: mixer.clone(),
                name: "larity-mic-capture",
                processor: mic_processor,
                ring: mic_ring.clone(),
                running: mic_running,
                source: SourceType::Mic,
            });
            let mic_unpark = mic_worker.thread_handle();

            let mic_stream = build_pcm_stream(
                mic_format,
                &mic_device,
                &mic_config,
                &mic_ring,
                &mic_unpark,
                &mic_failed,
            )?;

            mic_stream.play().map_err(|e| e.to_string())?;

            (Some(mic_stream), Some(mic_worker))
        };

    #[cfg(target_os = "macos")]
    let mut mac_capture = None;
    let mut sys_stream = None;
    let mut sys_worker = None;
    #[cfg(not(target_os = "linux"))]
    let sys_task = None;
    #[cfg(target_os = "linux")]
    let mut sys_task = None;
    let mut sys_backend = None;
    let mut sys_error: Option<String> = None;

    // 2. Setup System Audio (only if host / mixer initialized).
    // Best-effort: a loopback failure must not abort mic capture (P1.13).
    // Errors are collected and reported via `audio_capture_status`.
    if matches!(
        mode,
        CaptureMode::Host | CaptureMode::SystemOnly | CaptureMode::ProbeSystemTone
    ) && let Some(m) = &mixer
    {
        let setup: Result<(), String> = (|| {
            if cfg!(target_os = "linux") {
                #[cfg(target_os = "linux")]
                {
                    let (backend, task) = crate::audio::linux_capture::start_linux_sys_capture(
                        m.queue(),
                        sys_failed.clone(),
                    )?;
                    sys_backend = Some(backend);
                    sys_task = Some(task);
                }
            } else if cfg!(target_os = "macos") {
                #[cfg(target_os = "macos")]
                {
                    let ring = Arc::new(SpscRing::new(RING_CAPACITY));
                    let worker = StreamWorker::spawn(WorkerParams {
                        amplitude: amplitude.clone(),
                        app: app.clone(),
                        is_mic: false,
                        preview: None,
                        mixer: Some(m.clone()),
                        name: "larity-sys-capture",
                        processor: AudioProcessor::new(48000, 1),
                        ring: ring.clone(),
                        running: Arc::new(AtomicBool::new(true)),
                        source: SourceType::Sys,
                    });
                    mac_capture = Some(super::macos_capture::start(
                        sys_device_id.as_deref(),
                        mode != CaptureMode::ProbeSystemTone,
                        ring,
                        worker.thread_handle(),
                        sys_failed.clone(),
                    )?);
                    sys_backend = Some("screencapturekit");
                    sys_worker = Some(worker);
                }
            } else {
                // WASAPI loopback uses the output device's mix format.
                let sys_device = if let Some(id) = sys_device_id {
                    host.output_devices()
                        .map_err(|e| e.to_string())?
                        .find(|d| d.id().is_ok_and(|key| key.to_string() == id))
                        .ok_or("Selected output is no longer available")?
                } else {
                    host.default_output_device()
                        .ok_or("No default output device available for loopback")?
                };
                let sys_id = sys_device
                    .id()
                    .map(|id| id.to_string())
                    .map_err(|e| e.to_string())?;
                println!("Using Sys device (hash): {}", short_hash(&sys_id));

                let sys_config = sys_device
                    .default_output_config()
                    .map_err(|e| e.to_string())?;

                let sys_format = sys_config.sample_format();
                let sys_config: cpal::StreamConfig = sys_config.into();
                let sys_processor = AudioProcessor::new(
                    sys_config.sample_rate as usize,
                    sys_config.channels as usize,
                );

                let sys_ring = Arc::new(SpscRing::interleaved(
                    RING_CAPACITY,
                    sys_config.channels as usize,
                ));
                let sys_running = Arc::new(AtomicBool::new(true));
                let worker = StreamWorker::spawn(WorkerParams {
                    amplitude: amplitude.clone(),
                    app: app.clone(),
                    is_mic: false,
                    preview: None,
                    mixer: Some(m.clone()),
                    name: "larity-sys-capture",
                    processor: sys_processor,
                    ring: sys_ring.clone(),
                    running: sys_running,
                    source: SourceType::Sys,
                });
                let sys_unpark = worker.thread_handle();
                sys_worker = Some(worker);

                let stream = build_pcm_stream(
                    sys_format,
                    &sys_device,
                    &sys_config,
                    &sys_ring,
                    &sys_unpark,
                    &sys_failed,
                )?;

                stream.play().map_err(|e| e.to_string())?;
                sys_backend = Some("wasapi");
                sys_stream = Some(stream);
            }
            Ok(())
        })();
        if let Err(e) = setup {
            if matches!(mode, CaptureMode::SystemOnly | CaptureMode::ProbeSystemTone) {
                return Err(e);
            }
            sys_error = Some(e.clone());
            eprintln!(
                "system audio capture failed, continuing with mic only: {}",
                e
            );
        }
    }

    Ok(CaptureHandles {
        #[cfg(target_os = "macos")]
        mac_capture,
        _mic_stream: mic_stream,
        _sys_stream: sys_stream,
        _mic_worker: mic_worker,
        _sys_worker: sys_worker,
        sys_task,
        sys_backend,
        sys_error,
        sys_failed,
        mic_failed,
        _mixer: mixer,
    })
}
