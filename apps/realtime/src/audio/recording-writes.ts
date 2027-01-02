import { recordHistogram } from "@larity/stt/metrics";

interface Burst {
  count: number;
  intervalMs: number;
}

// Each channel has at most one active write and its own bounded backlog.
// Limit simultaneous uploads and recording transactions across the worker
// so a synchronized 128-frame flush cannot monopolize the database pool.
export class RecordingWrites {
  private available: number;
  private readonly pending: (() => void)[] = [];
  private readonly waitMetric: string;
  private readonly burst?: Burst;
  private starts = 0;
  constructor(
    capacity: number,
    waitMetric = "realtime.recording_wait_ms",
    burst?: Burst
  ) {
    this.waitMetric = waitMetric;
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new RangeError("Invalid recording concurrency");
    }
    if (
      burst &&
      (!Number.isSafeInteger(burst.count) ||
        burst.count < 1 ||
        !Number.isSafeInteger(burst.intervalMs) ||
        burst.intervalMs < 1)
    ) {
      throw new RangeError("Invalid recording burst");
    }
    this.burst = burst;
    this.available = capacity;
  }

  // Limit synchronous upload preparation separately from network concurrency.
  // A quiet channel starts immediately. Only bursts wait for the next group.
  private take() {
    const limit = this.burst;
    if (!this.available || (limit && this.starts >= limit.count)) {
      return false;
    }
    this.available--;
    if (limit && ++this.starts === 1) {
      setTimeout(() => {
        this.starts = 0;
        this.resume();
      }, limit.intervalMs);
    }
    return true;
  }
  private resume() {
    while (this.pending.length && this.take()) {
      this.pending.shift()?.();
    }
  }
  async run<T>(write: () => Promise<T>): Promise<T> {
    if (!this.take()) {
      const queued = performance.now();
      await new Promise<void>((resolve) => this.pending.push(resolve));
      recordHistogram(this.waitMetric, performance.now() - queued);
    }
    try {
      return await write();
    } finally {
      this.available++;
      this.resume();
    }
  }
}
