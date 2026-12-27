import {
  type Channel,
  decodeAudio,
  frameSamples,
} from "@larity/contracts/audio";

export interface Gap {
  channel: Channel;
  lengthSamples: number;
  offsetSamples: number;
}
const maxGaps = 8192;
// recording_segments.lengthSamples is a signed PostgreSQL integer.
const maxGapFrames = Math.floor(0x7f_ff_ff_ff / frameSamples);

export class AudioTimeline {
  private tail?: [number, number];
  private readonly next: [number, number];
  constructor(initial: readonly [number, number] = [0, 0]) {
    this.next = [...initial];
  }
  get cursors(): readonly [number, number] {
    return this.next;
  }
  readonly gaps: Gap[] = [];
  finish(cursors: unknown, complete = true) {
    if (!Array.isArray(cursors) || cursors.length !== 2) {
      return false;
    }
    if (
      !cursors.every(
        (n, i) =>
          Number.isSafeInteger(n) &&
          n >= (this.next[i] ?? 0) &&
          n <= 0xff_ff_ff_ff &&
          n - (this.next[i] ?? 0) <= maxGapFrames
      )
    ) {
      return false;
    }
    const tails = cursors.filter((n, i) => n > (this.next[i] ?? 0));
    if (this.gaps.length + tails.length > maxGaps) {
      return false;
    }
    if (!complete) {
      // An incomplete end announces captured audio that may still arrive.
      // Do not advance either channel or reject a late frame as a duplicate.
      this.tail = [
        Math.max(this.tail?.[0] ?? 0, cursors[0]),
        Math.max(this.tail?.[1] ?? 0, cursors[1]),
      ];
      return true;
    }
    for (const channel of [0, 1] as const) {
      const end = Number(cursors[channel]);
      const next = this.next[channel];
      if (end > next) {
        this.gaps.push({
          channel,
          offsetSamples: next * frameSamples,
          lengthSamples: (end - next) * frameSamples,
        });
        this.next[channel] = end;
      }
    }
    return true;
  }
  closeTail() {
    const tail = this.tail;
    if (!tail || (tail[0] <= this.next[0] && tail[1] <= this.next[1])) {
      return;
    }
    if (
      !this.finish([
        Math.max(this.next[0], tail[0]),
        Math.max(this.next[1], tail[1]),
      ])
    ) {
      throw new Error("Invalid recording tail");
    }
    return this.cursors;
  }
  accept(bytes: Uint8Array) {
    const packet = decodeAudio(bytes);
    if (!packet) {
      return null;
    }
    const { sequence, channel } = packet;
    const expected = this.next[channel];
    if (sequence < expected) {
      return { kind: "duplicate", channel, nextSequence: expected } as const;
    }
    const missing = sequence - expected;
    if (missing > 0) {
      if (missing > maxGapFrames || this.gaps.length >= maxGaps - 2) {
        return null;
      }
      this.gaps.push({
        channel,
        offsetSamples: expected * frameSamples,
        lengthSamples: missing * frameSamples,
      });
    }
    this.next[channel] = sequence + 1;
    return {
      kind: "audio",
      ...packet,
      nextSequence: sequence + 1,
      missing,
    } as const;
  }
}
