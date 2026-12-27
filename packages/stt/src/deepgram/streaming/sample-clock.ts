// Provider offsets restart at zero on every socket. Keep only discontinuities
// between samples sent to that socket and samples captured by the desktop.
export class SampleClock {
  private sent = 0;
  sequenced = false;
  private readonly anchors: { at: number; delta: number }[] = [];

  sentFrame(sequence: number | undefined, samples: number) {
    if (sequence !== undefined) {
      this.sequenced = true;
      const delta = sequence * 512 - this.sent;
      if (delta !== (this.anchors.at(-1)?.delta ?? 0)) {
        this.anchors.push({ at: this.sent, delta });
      }
    }
    this.sent += samples;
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
