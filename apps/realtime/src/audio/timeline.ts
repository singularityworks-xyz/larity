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

export class AudioTimeline {
  private readonly next: [number, number];
  constructor(initial: readonly [number, number] = [0, 0]) {
    this.next = [...initial];
  }
  get cursors(): readonly [number, number] {
    return this.next;
  }
  readonly gaps: Gap[] = [];
  finish(cursors: unknown) {
    if (!Array.isArray(cursors) || cursors.length !== 2) {
      return false;
    }
    if (
      !cursors.every(
        (n, i) =>
          Number.isSafeInteger(n) &&
          n >= (this.next[i] ?? 0) &&
          n <= 0xff_ff_ff_ff
      )
    ) {
      return false;
    }
    const tails = cursors.filter((n, i) => n > (this.next[i] ?? 0));
    if (this.gaps.length + tails.length > maxGaps) {
      return false;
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
      if (this.gaps.length >= maxGaps - 2) {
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
