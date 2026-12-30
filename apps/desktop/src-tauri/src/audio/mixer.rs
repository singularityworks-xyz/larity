use byteorder::{LittleEndian, WriteBytesExt};
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tauri::ipc::{Channel, Response};
use tokio::sync::Notify;

/// Low bits identify the mic or system audio channel.
const WS_AUDIO_TAG_MIC: u8 = 0;
const WS_AUDIO_TAG_SYS: u8 = 1;
const SEQUENCED_FRAME_FLAG: u8 = 0x80;

/// Native frame: `[0x80 | channel][timestamp_ms: u64 LE][sequence: u32 LE][PCM16 LE…]`.
pub const FRAME_HEADER_LEN: usize = 1 + 8 + 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceType {
    Mic,
    Sys,
}

impl SourceType {
    fn wire_tag(self) -> u8 {
        match self {
            SourceType::Mic => WS_AUDIO_TAG_MIC,
            SourceType::Sys => WS_AUDIO_TAG_SYS,
        }
    }
}

pub struct MixerMessage {
    pub source: SourceType,
    pub timestamp_ms: u64,
    pub samples: Vec<i16>,
}

pub(super) fn build_tagged_frame(
    tag: u8,
    timestamp_ms: u64,
    sequence: u32,
    samples: &[i16],
) -> Vec<u8> {
    let mut payload = Vec::with_capacity(FRAME_HEADER_LEN + samples.len() * 2);
    payload.push(SEQUENCED_FRAME_FLAG | tag);
    payload
        .write_u64::<LittleEndian>(timestamp_ms)
        .expect("Vec write cannot fail");
    payload
        .write_u32::<LittleEndian>(sequence)
        .expect("Vec write cannot fail");
    for &sample in samples {
        payload
            .write_i16::<LittleEndian>(sample)
            .expect("Vec write cannot fail");
    }
    payload
}

pub struct AudioMixer {
    queue: BoundedMixerQueue,
    completion: Mutex<Option<tauri::async_runtime::JoinHandle<Result<usize, String>>>>,
}

/// Bounded mixer queue with drop-oldest backpressure (P4.3). Cloneable so
/// the Linux `parec` task can share the worker's queue.
///
/// A `VecDeque` + `Notify` (rather than `tokio::mpsc`) because drop-oldest
/// needs producer-side access to the head, which `mpsc::Sender` cannot pop.
/// The `std` mutex is held only for microsecond push/drain sections, never
/// across `.await`, and producers are a mix of sync (worker thread) and
/// async (loopback task) contexts.
#[derive(Clone)]
pub struct BoundedMixerQueue {
    shared: Arc<SharedQueue>,
}

struct SharedQueue {
    state: Mutex<QueueState>,
    notify: Notify,
    dropped: Arc<AtomicU64>,
    closed: AtomicBool,
}

struct QueueState {
    frames: VecDeque<(u32, MixerMessage)>,
    next_sequence: [u32; 2],
    last_frame_ms: [Option<u64>; 2],
}

pub const MIXER_CHANNEL_CAPACITY: usize = 16;

impl BoundedMixerQueue {
    fn new() -> Self {
        Self {
            shared: Arc::new(SharedQueue {
                state: Mutex::new(QueueState {
                    frames: VecDeque::with_capacity(MIXER_CHANNEL_CAPACITY),
                    next_sequence: [0; 2],
                    last_frame_ms: [None; 2],
                }),
                notify: Notify::new(),
                dropped: Arc::new(AtomicU64::new(0)),
                closed: AtomicBool::new(false),
            }),
        }
    }

    pub fn send_drop_oldest(&self, msg: MixerMessage) {
        let mut state = self.shared.state.lock().expect("mixer queue lock");
        state.last_frame_ms[usize::from(msg.source.wire_tag())] = Some(msg.timestamp_ms);
        let next = &mut state.next_sequence[usize::from(msg.source.wire_tag())];
        let sequence = *next;
        *next = sequence.wrapping_add(1);
        if state.frames.len() >= MIXER_CHANNEL_CAPACITY {
            state.frames.pop_front();
            self.shared.dropped.fetch_add(1, Ordering::Relaxed);
        }
        state.frames.push_back((sequence, msg));
        self.shared.notify.notify_one();
    }

    fn close(&self) {
        self.shared.closed.store(true, Ordering::Release);
        self.shared.notify.notify_one();
    }

    pub fn dropped_count(&self) -> u64 {
        self.shared.dropped.load(Ordering::Relaxed)
    }

    pub fn dropped_handle(&self) -> Arc<AtomicU64> {
        self.shared.dropped.clone()
    }

    pub fn is_closed(&self) -> bool {
        self.shared.closed.load(Ordering::Acquire)
    }
}

impl SharedQueue {
    fn drain_frames(&self) -> Vec<(u32, MixerMessage)> {
        self.state
            .lock()
            .expect("mixer queue lock")
            .frames
            .drain(..)
            .collect()
    }
}

impl AudioMixer {
    pub fn new(on_audio_frame: Channel<Response>) -> Self {
        let queue = BoundedMixerQueue::new();
        let shared = queue.shared.clone();

        let task = tauri::async_runtime::spawn(run_forward_loop(shared, on_audio_frame));
        Self {
            queue,
            completion: Mutex::new(Some(task)),
        }
    }

    pub fn take_completion(
        &self,
    ) -> Option<tauri::async_runtime::JoinHandle<Result<usize, String>>> {
        self.completion.lock().expect("mixer completion").take()
    }

    pub fn send(&self, msg: MixerMessage) {
        self.queue.send_drop_oldest(msg);
    }

    pub fn metrics(&self) -> (usize, [Option<u64>; 2]) {
        let state = self.queue.shared.state.lock().expect("mixer queue lock");
        (state.frames.len(), state.last_frame_ms)
    }
    pub fn queue(&self) -> BoundedMixerQueue {
        self.queue.clone()
    }

    pub fn dropped_count(&self) -> u64 {
        self.queue.dropped_count()
    }

    pub fn dropped_handle(&self) -> Arc<AtomicU64> {
        self.queue.dropped_handle()
    }
}

impl Drop for AudioMixer {
    fn drop(&mut self) {
        self.queue.close();
    }
}

async fn run_forward_loop(
    shared: Arc<SharedQueue>,
    on_audio_frame: Channel<Response>,
) -> Result<usize, String> {
    let mut sent = 0;
    let mut failed = false;
    loop {
        // Read close before draining so a last enqueue between drain and
        // close cannot be mistaken for an already empty, closed queue.
        let closed = shared.closed.load(Ordering::Acquire);
        let batch = shared.drain_frames();
        if batch.is_empty() {
            if closed {
                if failed {
                    return Err("Audio channel delivery failed".into());
                }
                return Ok(sent);
            }
            shared.notify.notified().await;
            continue;
        }
        for (sequence, msg) in batch {
            let payload = build_tagged_frame(
                msg.source.wire_tag(),
                msg.timestamp_ms,
                sequence,
                &msg.samples,
            );
            if on_audio_frame.send(Response::new(payload)).is_ok() {
                sent += 1;
            } else {
                failed = true;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn closing_drains_queued_frames_before_reporting_delivery() {
        let queue = BoundedMixerQueue::new();
        queue.send_drop_oldest(test_message(SourceType::Mic));
        queue.send_drop_oldest(test_message(SourceType::Sys));
        queue.close();
        let count = run_forward_loop(queue.shared, Channel::new(|_| Ok(())))
            .await
            .unwrap();
        assert_eq!(count, 2);
    }

    fn test_message(source: SourceType) -> MixerMessage {
        MixerMessage {
            source,
            timestamp_ms: 1,
            samples: vec![0; 8],
        }
    }

    #[test]
    fn source_types_distinct() {
        assert_ne!(SourceType::Mic, SourceType::Sys);
    }

    #[test]
    fn wire_tags_match_stt_constants() {
        assert_eq!(SourceType::Mic.wire_tag(), 0);
        assert_eq!(SourceType::Sys.wire_tag(), 1);
    }

    #[test]
    fn bounded_queue_drops_oldest_not_newest() {
        let queue = BoundedMixerQueue::new();
        for _ in 0..MIXER_CHANNEL_CAPACITY {
            queue.send_drop_oldest(test_message(SourceType::Mic));
        }
        queue.send_drop_oldest(MixerMessage {
            source: SourceType::Sys,
            timestamp_ms: 2,
            samples: vec![0; 8],
        });
        queue.send_drop_oldest(MixerMessage {
            source: SourceType::Sys,
            timestamp_ms: 3,
            samples: vec![0; 8],
        });
        assert_eq!(queue.dropped_count(), 2);
        let drained = queue.shared.drain_frames();
        assert_eq!(drained.len(), MIXER_CHANNEL_CAPACITY);
        assert_eq!((drained[0].0, drained[0].1.source), (2, SourceType::Mic));
        let last = &drained[MIXER_CHANNEL_CAPACITY - 2..];
        assert_eq!((last[0].0, last[0].1.timestamp_ms), (0, 2));
        assert_eq!((last[1].0, last[1].1.timestamp_ms), (1, 3));

        queue.send_drop_oldest(test_message(SourceType::Mic));
        queue.send_drop_oldest(test_message(SourceType::Sys));
        let after_drain = queue.shared.drain_frames();
        assert_eq!(after_drain[0].0, MIXER_CHANNEL_CAPACITY as u32);
        assert_eq!(after_drain[1].0, 2);
    }

    #[test]
    fn bounded_queue_counts_every_shed_frame() {
        let queue = BoundedMixerQueue::new();
        queue.send_drop_oldest(test_message(SourceType::Mic));
        for _ in 0..(MIXER_CHANNEL_CAPACITY + 4) {
            queue.send_drop_oldest(test_message(SourceType::Sys));
        }
        assert_eq!(queue.dropped_count(), 5);
        let drained = queue.shared.drain_frames();
        assert_eq!(drained.len(), MIXER_CHANNEL_CAPACITY);
        assert_eq!(
            drained[MIXER_CHANNEL_CAPACITY - 1].1.source,
            SourceType::Sys
        );
    }

    #[test]
    fn tagged_frame_layout_round_trips() {
        let mut samples = [0i16; 512];
        samples[..5].copy_from_slice(&[0, 1, -1, i16::MAX, i16::MIN]);
        let frame = build_tagged_frame(WS_AUDIO_TAG_SYS, 0x0102030405060708, 0x11223344, &samples);
        assert_eq!(frame.len(), 1037);
        assert_eq!(frame[0], 0x81);
        assert_eq!(
            build_tagged_frame(WS_AUDIO_TAG_MIC, 0, 0, &samples)[0],
            0x80
        );
        assert_eq!(
            u64::from_le_bytes(frame[1..9].try_into().unwrap()),
            0x0102030405060708
        );
        assert_eq!(&frame[9..13], &[0x44, 0x33, 0x22, 0x11]);
        let decoded: Vec<i16> = frame[13..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|[lo, hi]| i16::from_le_bytes([*lo, *hi]))
            .collect();
        assert_eq!(decoded, samples);
    }
}
