use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SizedSample};
use std::f32::consts::TAU;

const FREQUENCIES: [f32; 2] = [875.0, 1375.0];
const CAPTURE_RATE: f32 = 16_000.0;

fn waveform(frame: usize, rate: u32) -> f32 {
    let time = frame as f32 / rate as f32;
    let position = time - 0.12;
    let envelope = (position.min(0.72 - position) / 0.045).clamp(0.0, 1.0);
    envelope
        * 0.055
        * FREQUENCIES
            .iter()
            .map(|frequency| (TAU * frequency * position).sin())
            .sum::<f32>()
}

pub fn start() -> Result<cpal::Stream, String> {
    let device = cpal::default_host()
        .default_output_device()
        .ok_or("No default audio output is available")?;
    let config = device.default_output_config().map_err(|e| e.to_string())?;
    let format = config.sample_format();
    let config = config.into();
    use cpal::SampleFormat::*;
    let stream = match format {
        F32 => build::<f32>(&device, &config),
        F64 => build::<f64>(&device, &config),
        I8 => build::<i8>(&device, &config),
        I16 => build::<i16>(&device, &config),
        I24 => build::<cpal::I24>(&device, &config),
        I32 => build::<i32>(&device, &config),
        I64 => build::<i64>(&device, &config),
        U8 => build::<u8>(&device, &config),
        U16 => build::<u16>(&device, &config),
        U32 => build::<u32>(&device, &config),
        U64 => build::<u64>(&device, &config),
        _ => return Err("Unsupported audio output format".into()),
    }
    .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    Ok(stream)
}

fn build<T: SizedSample + FromSample<f32> + Send + 'static>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
) -> Result<cpal::Stream, cpal::BuildStreamError> {
    let rate = config.sample_rate;
    let channels = usize::from(config.channels);
    let samples = (0..rate as usize)
        .map(|frame| T::from_sample(waveform(frame, rate)))
        .collect::<Vec<_>>();
    let mut playback = samples.into_iter();
    device.build_output_stream(
        config,
        move |data: &mut [T], _| {
            for frame in data.chunks_mut(channels) {
                frame.fill(playback.next().unwrap_or_else(|| T::from_sample(0.0)));
            }
        },
        |error| eprintln!("System audio test playback failed: {error}"),
        None,
    )
}

pub fn detected(bytes: &[u8]) -> bool {
    // Require both frequencies to contribute significant energy in a capture frame.
    // Silence, steady background noise, and a single unrelated tone cannot pass.
    let samples = bytes.as_chunks::<2>().0;
    let energy = samples
        .iter()
        .map(|pair| f32::from(i16::from_le_bytes(*pair)).powi(2))
        .sum::<f32>();
    let count = samples.len() as f32;
    if energy < count * 32.0_f32.powi(2) {
        return false;
    }
    FREQUENCIES.iter().all(|frequency| {
        let coefficient = 2.0 * (TAU * frequency / CAPTURE_RATE).cos();
        let (previous, previous_two) = samples.iter().fold((0.0, 0.0), |(a, b), pair| {
            (
                f32::from(i16::from_le_bytes(*pair)) + coefficient * a - b,
                a,
            )
        });
        let power = previous * previous + previous_two * previous_two
            - coefficient * previous * previous_two;
        power > energy * count * 0.12
    })
}

#[test]
fn test_tone_requires_both_frequencies_above_silence() {
    let pcm = |sample: &dyn Fn(usize) -> f32| {
        (0..512)
            .flat_map(|i| ((sample(i) * 32767.0) as i16).to_le_bytes())
            .collect::<Vec<_>>()
    };
    assert!(detected(&pcm(&|i| waveform(4000 + i, 16_000))));
    assert!(!detected(&pcm(&|_| 0.0)));
    assert!(!detected(&pcm(&|i| {
        (TAU * FREQUENCIES[0] * i as f32 / CAPTURE_RATE).sin() * 0.1
    })));
    assert!(!detected(&pcm(&|i| waveform(4000 + i, 16_000) * 0.001)));
}
