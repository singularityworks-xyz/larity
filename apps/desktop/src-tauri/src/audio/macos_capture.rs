use super::ring::SpscRing;
use screencapturekit::prelude::*;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::Thread;

pub struct SystemCapture(SCStream);

impl Drop for SystemCapture {
    fn drop(&mut self) {
        let _ = self.0.stop_capture();
    }
}

fn source_id(app: &SCRunningApplication) -> String {
    format!("{}:{}", app.process_id(), app.bundle_identifier())
}

pub fn sources() -> Result<Vec<super::AudioDevice>, String> {
    let content = SCShareableContent::get().map_err(|e| e.to_string())?;
    let mut sources: Vec<_> = content
        .applications()
        .into_iter()
        .filter(|app| {
            app.process_id() != std::process::id() as i32 && !app.bundle_identifier().is_empty()
        })
        .filter_map(|app| {
            let name = app.application_name();
            (!name.trim().is_empty()).then(|| super::AudioDevice {
                id: source_id(&app),
                name,
                is_default: false,
            })
        })
        .collect();
    sources.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(sources)
}

pub fn start(
    application: Option<&str>,
    exclude_current_process: bool,
    ring: Arc<SpscRing>,
    worker: Thread,
    failed: Arc<AtomicBool>,
) -> Result<SystemCapture, String> {
    let content = SCShareableContent::get().map_err(|e| e.to_string())?;
    let display = content
        .displays()
        .into_iter()
        .next()
        .ok_or("No display available for system audio")?;
    let filter = SCContentFilter::create().with_display(&display);
    let filter = if let Some(id) = application {
        let selected=content.applications().into_iter()
            .find(|app|source_id(app)==id && app.process_id()!=std::process::id() as i32)
            .ok_or("Selected application is no longer available. Rejoin to choose another application.")?;
        filter
            .with_including_applications(&[&selected], &[])
            .build()
    } else {
        filter.with_excluding_windows(&[]).build()
    };
    let config = SCStreamConfiguration::new()
        .with_width(2)
        .with_height(2)
        .with_captures_audio(true)
        .with_excludes_current_process_audio(exclude_current_process)
        .with_sample_rate(48000)
        .with_channel_count(1);

    let stopped = failed.clone();
    let delegate = screencapturekit::stream::ErrorHandler::new(move |_| {
        stopped.store(true, Ordering::Release)
    });
    let mut stream = SCStream::new_with_delegate(&filter, &config, delegate);
    // Subscribe only to audio. ScreenCaptureKit supplies mono Float32 PCM.
    stream
        .add_output_handler(
            move |sample: CMSampleBuffer, _kind: SCStreamOutputType| {
                if !sample.format_description().is_some_and(|format| {
                    format.is_pcm()
                        && format.audio_is_float()
                        && !format.audio_is_big_endian()
                        && format.audio_bits_per_channel() == Some(32)
                        && format.audio_channel_count() == Some(1)
                        && format.audio_sample_rate() == Some(48000.0)
                }) {
                    failed.store(true, Ordering::Release);
                    return;
                }
                let Some(buffers) = sample.audio_buffer_list() else {
                    return;
                };
                let Some(buffer) = buffers.get(0) else { return };
                let mut scratch = [0.0_f32; 512];
                for piece in buffer.data().as_chunks::<4>().0.chunks(scratch.len()) {
                    for (out, bytes) in scratch.iter_mut().zip(piece) {
                        *out = f32::from_le_bytes(*bytes);
                    }
                    ring.push(&scratch[..piece.len()]);
                }
                worker.unpark();
            },
            SCStreamOutputType::Audio,
        )
        .ok_or("Cannot attach system audio output")?;
    stream.start_capture().map_err(|e| e.to_string())?;
    Ok(SystemCapture(stream))
}
