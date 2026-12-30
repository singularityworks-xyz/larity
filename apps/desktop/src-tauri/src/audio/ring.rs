use std::sync::atomic::AtomicU32;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

/// Single-producer / single-consumer ring of `f32` samples (P4.2).
///
/// A single callback publishes samples with a release store to write_pos.
/// The worker consumes them before publishing read_pos. Atomic sample bits
/// avoid aliasing the entire backing slice across threads. One producer and
/// one consumer are still required for ordering. Neither path allocates.
pub struct SpscRing {
    buf: Box<[AtomicU32]>,
    channels: usize,
    mask: usize,
    capacity: usize,
    write_pos: AtomicUsize,
    read_pos: AtomicUsize,
    dropped: AtomicU64,
}

impl SpscRing {
    pub fn new(capacity: usize) -> Self {
        Self::interleaved(capacity, 1)
    }

    pub fn interleaved(capacity: usize, channels: usize) -> Self {
        assert!(channels > 0);
        let capacity = capacity.next_power_of_two().max(1024);
        Self {
            buf: (0..capacity).map(|_| AtomicU32::default()).collect(),
            channels,
            mask: capacity - 1,
            capacity,
            write_pos: AtomicUsize::new(0),
            read_pos: AtomicUsize::new(0),
            dropped: AtomicU64::new(0),
        }
    }

    pub fn len(&self) -> usize {
        let w = self.write_pos.load(Ordering::Acquire);
        let r = self.read_pos.load(Ordering::Acquire);
        w.wrapping_sub(r).min(self.capacity)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    pub fn push(&self, data: &[f32]) -> usize {
        if data.is_empty() {
            return 0;
        }
        let w = self.write_pos.load(Ordering::Relaxed);
        let r = self.read_pos.load(Ordering::Acquire);
        let free = self.capacity.saturating_sub(w.wrapping_sub(r));
        let n = data.len().min(free);
        let n = n - n % self.channels;
        if n < data.len() {
            self.dropped
                .fetch_add((data.len() - n) as u64, Ordering::Relaxed);
        }
        if n == 0 {
            return 0;
        }
        for (i, sample) in data[..n].iter().enumerate() {
            self.buf[w.wrapping_add(i) & self.mask].store(sample.to_bits(), Ordering::Relaxed);
        }
        self.write_pos.store(w.wrapping_add(n), Ordering::Release);
        n
    }

    pub fn pop(&self, out: &mut [f32]) -> usize {
        if out.is_empty() {
            return 0;
        }
        let r = self.read_pos.load(Ordering::Relaxed);
        let w = self.write_pos.load(Ordering::Acquire);
        let available = w.wrapping_sub(r).min(self.capacity);
        let n = out.len().min(available);
        if n == 0 {
            return 0;
        }
        for (i, sample) in out[..n].iter_mut().enumerate() {
            *sample =
                f32::from_bits(self.buf[r.wrapping_add(i) & self.mask].load(Ordering::Relaxed));
        }
        self.read_pos.store(r.wrapping_add(n), Ordering::Release);
        n
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overflow_drops_whole_surround_frames() {
        let ring = SpscRing::interleaved(1024, 6);
        assert_eq!(ring.push(&[0.; 1026]), 1020);
        assert_eq!(ring.dropped(), 6);
    }

    #[test]
    fn push_pop_round_trip() {
        let ring = SpscRing::new(1024);
        let input: Vec<f32> = (0..100).map(|i| i as f32).collect();
        assert_eq!(ring.push(&input), 100);
        let mut out = vec![0.0; 100];
        assert_eq!(ring.pop(&mut out), 100);
        assert_eq!(out, input);
        assert!(ring.is_empty());
    }

    #[test]
    fn wraparound_preserves_order() {
        let ring = SpscRing::new(1024);
        let first: Vec<f32> = (0..900).map(|i| i as f32).collect();
        assert_eq!(ring.push(&first), 900);
        let mut drain = vec![0.0; 500];
        assert_eq!(ring.pop(&mut drain), 500);
        let second: Vec<f32> = (900..1600).map(|i| i as f32).collect();
        assert_eq!(ring.push(&second), 624);
        assert_eq!(ring.dropped(), 76);
        let mut rest = vec![0.0; 1024];
        let n = ring.pop(&mut rest);
        assert_eq!(n, 1024);
        assert_eq!(rest[0], 500.0);
        assert_eq!(rest[n - 1], 900.0 + 623.0);
        assert!(ring.is_empty());
    }

    #[test]
    fn empty_pop_reads_nothing() {
        let ring = SpscRing::new(1024);
        let mut out = vec![0.0; 64];
        assert_eq!(ring.pop(&mut out), 0);
        assert_eq!(ring.push(&[]), 0);
    }

    #[test]
    fn spsc_thread_smoke() {
        let ring = std::sync::Arc::new(SpscRing::new(8192));
        let producer = ring.clone();
        let handle = std::thread::spawn(move || {
            let mut received = 0usize;
            let mut expected = 0.0f32;
            let mut buf = vec![0.0; 512];
            while received < 4096 {
                let n = producer.pop(&mut buf);
                for &v in &buf[..n] {
                    assert_eq!(v, expected);
                    expected += 1.0;
                }
                received += n;
                if n == 0 {
                    std::thread::yield_now();
                }
            }
        });
        let mut sent = 0.0f32;
        let mut chunk = vec![0.0; 300];
        while sent < 4096.0 {
            for v in chunk.iter_mut() {
                *v = sent;
                sent += 1.0;
            }
            assert_eq!(ring.push(&chunk), 300);
        }
        handle.join().unwrap();
        assert_eq!(ring.dropped(), 0);
    }
}
