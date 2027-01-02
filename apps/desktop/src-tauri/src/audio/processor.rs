use rubato::{FastFixedIn, PolynomialDegree, Resampler};

const TARGET_SAMPLE_RATE: usize = 16000;
const SAMPLES_PER_FRAME: usize = 512; // 32ms at 16kHz — matches Silero VAD chunk_size exactly
const RESAMPLE_CHUNK: usize = 512;

pub struct AudioProcessor {
    resampler: Option<FastFixedIn<f32>>,
    resample_scratch: Vec<f32>,
    stage: Box<[f32; RESAMPLE_CHUNK]>,
    input_sample_rate: usize,
    source_frames: usize,
    emitted: usize,
    partial_count: usize,
    partial_sum: f32,
    channels: usize,
    pre_buffer: Vec<f32>,
    post_buffer: Vec<f32>,
    chunk_size: usize,
}

impl AudioProcessor {
    pub fn new(input_sample_rate: usize, channels: usize) -> Self {
        let chunk_size = RESAMPLE_CHUNK; // Fixed input chunk size for the resampler
        let resampler = if input_sample_rate != TARGET_SAMPLE_RATE {
            let r = FastFixedIn::<f32>::new(
                TARGET_SAMPLE_RATE as f64 / input_sample_rate as f64,
                2.0,
                PolynomialDegree::Cubic,
                chunk_size,
                1,
            )
            .expect("Failed to create resampler");
            Some(r)
        } else {
            None
        };

        let resample_scratch = match &resampler {
            Some(r) => vec![0.0; r.output_frames_max()],
            None => Vec::new(),
        };

        Self {
            resampler,
            resample_scratch,
            stage: vec![0.0; RESAMPLE_CHUNK]
                .into_boxed_slice()
                .try_into()
                .expect("stage length is RESAMPLE_CHUNK"),
            input_sample_rate,
            source_frames: 0,
            emitted: 0,
            partial_count: 0,
            partial_sum: 0.,
            channels,
            pre_buffer: Vec::new(),
            post_buffer: Vec::new(),
            chunk_size,
        }
    }

    pub fn process(&mut self, interleaved_samples: &[f32]) -> Vec<Vec<i16>> {
        let mut chunks = Vec::new();
        self.process_into(interleaved_samples, &mut chunks);
        chunks
    }

    /// Same as `process`, but appends completed 512-sample frames into the
    /// caller-provided `frames_out` (P4.2: the worker reuses that Vec across
    /// drains; only the per-frame `Vec<i16>` payloads allocate, on the
    /// worker thread — never in the cpal callback).
    pub fn process_into(&mut self, interleaved_samples: &[f32], frames_out: &mut Vec<Vec<i16>>) {
        for sample in interleaved_samples {
            self.partial_sum += sample;
            self.partial_count += 1;
            if self.partial_count == self.channels {
                self.pre_buffer
                    .push(self.partial_sum / self.channels as f32);
                self.partial_sum = 0.;
                self.partial_count = 0;
                self.source_frames += 1;
            }
        }
        self.resample();
        self.emit_frames(frames_out);
    }

    fn resample(&mut self) {
        if let Some(resampler) = &mut self.resampler {
            while self.pre_buffer.len() >= self.chunk_size {
                self.stage
                    .copy_from_slice(&self.pre_buffer[..self.chunk_size]);
                self.pre_buffer.drain(..self.chunk_size);
                let (_, generated) = resampler
                    .process_into_buffer(
                        &[self.stage.as_ref()],
                        std::slice::from_mut(&mut self.resample_scratch),
                        None,
                    )
                    .expect("Resampler failed");
                self.post_buffer
                    .extend_from_slice(&self.resample_scratch[..generated]);
            }
        } else {
            self.post_buffer.append(&mut self.pre_buffer);
        }
    }

    fn emit_frames(&mut self, frames_out: &mut Vec<Vec<i16>>) {
        while self.post_buffer.len() >= SAMPLES_PER_FRAME {
            let pcm = self
                .post_buffer
                .drain(..SAMPLES_PER_FRAME)
                .map(|s| (s.clamp(-1., 1.) * i16::MAX as f32) as i16)
                .collect();
            self.emitted += SAMPLES_PER_FRAME;
            frames_out.push(pcm);
        }
    }

    /// Drain filter latency and pad only the final wire frame. The processor
    /// belongs to this capture and must not be reused after finishing.
    pub fn finish(mut self, frames: &mut Vec<Vec<i16>>) {
        if self.source_frames == 0 {
            return;
        }
        let delay = self.resampler.as_ref().map_or(0, |r| r.output_delay());
        let total =
            (self.source_frames * TARGET_SAMPLE_RATE).div_ceil(self.input_sample_rate) + delay;
        let remaining = total.saturating_sub(self.emitted);
        while self.resampler.is_some() && self.post_buffer.len() < remaining {
            self.pre_buffer.resize(self.chunk_size, 0.);
            self.resample();
        }
        self.post_buffer.truncate(remaining);
        self.post_buffer
            .resize(remaining.next_multiple_of(SAMPLES_PER_FRAME), 0.);
        self.emit_frames(frames);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn surround_chunks_preserve_alignment() {
        let data = [1., 0., 0., 0., 0., 0.].repeat(2048);
        let mut processor = AudioProcessor::new(16000, 6);
        let frames: Vec<_> = data
            .chunks(8192)
            .flat_map(|chunk| processor.process(chunk))
            .collect();
        assert_eq!(frames.len(), 4);
        assert!(frames.iter().flatten().all(|&x| x == i16::MAX / 6));
    }

    #[test]
    fn final_partial_audio_is_padded_once() {
        for rate in [16000, 44100, 48000] {
            let mut processor = AudioProcessor::new(rate, 1);
            let mut frames = processor.process(&[0.7; 200]);
            processor.finish(&mut frames);
            assert_eq!(frames.len(), 1);
            assert!(frames[0].iter().any(|&v| v > 500));
            assert_eq!(frames[0][511], 0);
        }
    }

    #[test]
    fn test_process_no_resample_mono() {
        let mut processor = AudioProcessor::new(16000, 1);
        let samples = vec![0.5; 1024]; // 2 frames worth
        let chunks = processor.process(&samples);
        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[0].len(), SAMPLES_PER_FRAME); // 512 samples
    }

    #[test]
    fn test_process_downmix_stereo() {
        let mut processor = AudioProcessor::new(16000, 2);
        let mut samples = Vec::new();
        for _ in 0..1024 {
            samples.push(0.5); // L
            samples.push(0.5); // R
        }
        let chunks = processor.process(&samples);
        assert_eq!(chunks.len(), 2);
    }

    #[test]
    fn test_process_resample() {
        let mut processor = AudioProcessor::new(48000, 1);
        let samples = vec![0.0; 48000]; // 1 second of audio
        let chunks = processor.process(&samples);
        assert!(chunks.len() >= 30 && chunks.len() <= 33);
    }
}
