use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio::sync::Mutex;

pub mod amplitude;
pub mod engine;
#[cfg(target_os = "linux")]
pub mod linux_capture;
#[cfg(target_os = "macos")]
pub mod macos_capture;
pub mod mixer;
pub mod processor;
pub mod ring;
pub mod test_tone;
pub mod vad;

pub const OVERLAY_WINDOW_LABEL: &str = "meeting-overlay";
pub const MAIN_WINDOW_LABEL: &str = "main";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioCaptureStatus {
    pub active: bool,
    pub backend: String,
    pub error: Option<String>,
    /// Mixer frames shed by the bounded drop-oldest queue (P4.3).
    pub mixer_drops: u64,
    pub queue_depth: usize,
    pub last_frame_ms: [Option<u64>; 2],
    pub lost_samples: [u64; 2],
}

pub struct Capture {
    pub owner: String,
    pub handles: engine::CaptureHandles,
}

#[derive(Default)]
pub struct AudioState {
    pub capture: Mutex<Option<Capture>>,
}

#[derive(Clone)]
pub struct VadState {
    pub vad_tx: Arc<Mutex<Option<(String, vad::VadTx)>>>,
    /// Refcounted amplitude listeners (P4.4). Toggled from JS via
    /// `vad_set_amplitude_listener`; gates `raw-mic-amplitude` (overlay)
    /// and `vad-amplitude` (main window) at ≤15 Hz.
    pub amplitude_listeners: amplitude::AmplitudeListeners,
}

impl Default for VadState {
    fn default() -> Self {
        Self {
            vad_tx: Arc::new(Mutex::new(None)),
            amplitude_listeners: amplitude::AmplitudeListeners::default(),
        }
    }
}

#[cfg(test)]
mod transport;
