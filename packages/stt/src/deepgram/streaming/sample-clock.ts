// Provider offsets restart at zero on every socket. Keep only discontinuities
// between samples sent to that socket and samples captured by the desktop.
export class SampleClock {
  private sent = 0;
  sequenced = false;
  private readonly anchors: { at: number; delta: number }[] = [];
  private readonly captureAnchors: { at: number; ms: number }[] = [];

  sentFrame(
    sequence: number | undefined,
    samples: number,
    capturedAtMs?: number
  ) {
    if (sequence !== undefined) {
      this.sequenced = true;
      const delta = sequence * 512 - this.sent;
      if (delta !== (this.anchors.at(-1)?.delta ?? 0)) {
        this.anchors.push({ at: this.sent, delta });
      }
    }
    if (capturedAtMs !== undefined && capturedAtMs > 0) {
      const anchor = this.captureAnchors.at(-1);
      // Tolerate input-buffer jitter. Only reanchor on a forward discontinuity,
      // such as stopping and restarting capture without losing sequence IDs.
      if (
        !anchor ||
        capturedAtMs > anchor.ms + (this.sent - anchor.at) / 16 + 200
      ) {
        this.captureAnchors.push({ at: this.sent, ms: capturedAtMs });
      }
    }
    this.sent += samples;
  }

  captureTime(seconds: number, exclusiveEnd = false) {
    const sample = Math.round(seconds * 16_000);
    const anchor = this.captureAnchors.findLast(
      (a) => a.at <= sample - Number(exclusiveEnd)
    );
    return anchor ? anchor.ms + (sample - anchor.at) / 16 : undefined;
  }

  range(start: number, duration: number) {
    const offset = this.seconds(start);
    const end = this.seconds(start + duration, true);
    return { start: offset, duration: Math.max(0, end - offset) };
  }

  seconds(start: number, exclusiveEnd = false) {
    const sample = Math.round(start * 16_000);
    const anchor = this.anchors.findLast(
      (a) => a.at <= sample - Number(exclusiveEnd)
    );
    return anchor ? (sample + anchor.delta) / 16_000 : start;
  }
}
