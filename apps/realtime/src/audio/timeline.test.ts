import { expect, test } from "bun:test";
import { encodeAudio, frameBytes } from "@larity/contracts/audio";
import { AudioTimeline } from "./timeline";

test("per-channel retries are idempotent and gaps retain their original sample position", () => {
  const timeline = new AudioTimeline();
  const pcm = new Uint8Array(frameBytes);
  const first = encodeAudio(0, 0, 100, pcm);
  expect(timeline.accept(first)?.kind).toBe("audio");
  expect(timeline.accept(encodeAudio(1, 0, 100, pcm))?.kind).toBe("audio");
  expect(timeline.accept(encodeAudio(0, 33, 1156, pcm))).toMatchObject({
    kind: "audio",
    offsetSamples: 16_896,
    missing: 32,
  });
  expect(timeline.accept(first)).toEqual({
    kind: "duplicate",
    nextSequence: 34,
    channel: 0,
  });
  expect(timeline.gaps).toEqual([
    { channel: 0, offsetSamples: 512, lengthSamples: 16_384 },
  ]);
  expect(timeline.accept(first.subarray(0, 12))).toBeNull();
});
test("the final cursor accounts for missing tail frames without duplicating gaps", () => {
  const timeline = new AudioTimeline();
  expect(timeline.finish([3, 0])).toBe(true);
  expect(timeline.finish([3, 0])).toBe(true);
  expect(timeline.finish([2, 0])).toBe(false);
  expect(timeline.gaps).toEqual([
    { channel: 0, offsetSamples: 0, lengthSamples: 1536 },
  ]);
});

test("incomplete end hints are bounded, monotonic and applied once at close", () => {
  const timeline = new AudioTimeline([2, 1]);
  for (const invalid of [[1, 1], [2, 0x1_00_00_00_00], [2, 2.1], [2]]) {
    expect(timeline.finish(invalid, false)).toBe(false);
  }
  const end = [5, 2];
  expect(timeline.finish(end, false)).toBe(true);
  end[0] = 6;
  expect(timeline.finish([4, 3], false)).toBe(true);
  expect(timeline.cursors).toEqual([2, 1]);
  expect(timeline.gaps).toHaveLength(0);
  expect(timeline.closeTail()).toEqual([5, 3]);
  expect(timeline.closeTail()).toBeUndefined();
  expect(timeline.gaps).toHaveLength(2);
});

test("four hours of dual-channel sequence numbers survive repeated replay", () => {
  const timeline = new AudioTimeline();
  const pcm = new Uint8Array(frameBytes);
  const frames = 450_000;
  for (const channel of [0, 1] as const) {
    const packet = encodeAudio(channel, 0, 0, pcm);
    const view = new DataView(packet.buffer);
    for (let seq = 0; seq < frames; seq++) {
      view.setUint32(9, seq, true);
      if (timeline.accept(packet)?.kind !== "audio") {
        throw new Error(`Unexpected rejection at ${seq}`);
      }
      if (seq % 10_000 === 0) {
        expect(timeline.accept(packet)?.kind).toBe("duplicate");
      }
    }
  }
  expect(timeline.finish([frames, frames])).toBe(true);
  expect(timeline.gaps).toHaveLength(0);
});

test("rejects pathological fragmentation while reserving both tail gaps", () => {
  const timeline = new AudioTimeline();
  const pcm = new Uint8Array(frameBytes);
  for (let i = 0; i < 8190; i++) {
    timeline.accept(encodeAudio(0, 2 * i + 1, 0, pcm));
  }
  expect(timeline.accept(encodeAudio(0, 16_381, 0, pcm))).toBeNull();
  expect(timeline.finish([16_382, 1])).toBe(true);
  expect(timeline.gaps).toHaveLength(8192);
});

test("missing sample lengths must fit the recording segment column before changing a cursor", () => {
  const timeline = new AudioTimeline();
  const overflow = 2 ** 22;
  expect(timeline.finish([overflow, 0], false)).toBe(false);
  expect(timeline.finish([0, overflow])).toBe(false);
  expect(
    timeline.accept(encodeAudio(0, overflow, 100, new Uint8Array(frameBytes)))
  ).toBeNull();
  expect(timeline.cursors).toEqual([0, 0]);
  expect(timeline.gaps).toEqual([]);
});
