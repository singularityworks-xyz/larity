import { recordHistogram } from "@larity/stt/metrics";

// Each channel has at most one active write and its own bounded backlog.
// Limit simultaneous uploads and recording transactions across the worker
// so a synchronized 128-frame flush cannot monopolize the database pool.
export class RecordingWrites {
  private available: number;
  private readonly pending: (() => void)[] = [];
  private readonly waitMetric: string;
  constructor(capacity: number, waitMetric = "realtime.recording_wait_ms") {
    this.waitMetric = waitMetric;
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new RangeError("Invalid recording concurrency");
    }
    this.available = capacity;
  }
  async run<T>(write: () => Promise<T>): Promise<T> {
    if (this.available) {
      this.available--;
    } else {
      const queued = performance.now();
      await new Promise<void>((resolve) => this.pending.push(resolve));
      recordHistogram(this.waitMetric, performance.now() - queued);
    }
    try {
      return await write();
    } finally {
      const resume = this.pending.shift();
      if (resume) {
        resume();
      } else {
        this.available++;
      }
    }
  }
}
