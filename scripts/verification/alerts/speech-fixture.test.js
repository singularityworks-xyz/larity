import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  decodeFixture,
  lastSpeechMs,
  reviewedPcm,
  sourceClip,
} from "./speech-fixture.js";

test("an unrelated or modified file cannot be uploaded as the reviewed synthetic fixture", () => {
  expect(() => decodeFixture("untagged")).toThrow();
  expect(() =>
    decodeFixture("data:audio/mpeg;base64,QQ==".repeat(10))
  ).toThrow();
});

test("the audio clock excludes trailing silence and flags missing audio", () => {
  const pcm = Buffer.alloc(100 * 32);
  pcm.fill(60, 10 * 32, 40 * 32);
  expect(lastSpeechMs(pcm)).toBe(40);
  expect(() => lastSpeechMs(Buffer.alloc(3200))).toThrow();
});

test("associate a canonical segment with its strongest overlap even if it starts in leading silence", () => {
  const clips = [
    { id: "early", startMs: 1504, endMs: 10_542 },
    { id: "late", startMs: 15_168, endMs: 24_206 },
  ];
  expect(sourceClip(clips, { startMs: 0, durationMs: 8530 })).toBe(clips[0]);
  expect(sourceClip(clips, { startMs: 10_500, durationMs: 10_000 })).toBe(
    clips[1]
  );
  expect(
    sourceClip(clips, { startMs: 11_000, durationMs: 200 })
  ).toBeUndefined();
  expect(
    sourceClip(clips, { startMs: 10_541, durationMs: 4628 })
  ).toBeUndefined();
});

test("public speech replay requires the exact reviewed 16 kHz mono input and fails closed", () => {
  const pcm = Buffer.alloc(32_000, 60);
  const hash = createHash("sha256").update(pcm).digest("hex");
  expect(reviewedPcm(pcm, hash).speechMs).toBe(1000);
  expect(() => reviewedPcm(pcm, undefined)).toThrow();
  expect(() => reviewedPcm(Buffer.alloc(32_000), hash)).toThrow();
});

test("redact samples and route mixed speech by the start of each 32 ms frame", () => {
  const pcm = Buffer.alloc(32_000, 60);
  const expected = Buffer.from(pcm).fill(0, 1600, 4800);
  const digest = createHash("sha256").update(expected).digest("hex");
  const map = {
    seconds: 1,
    digest,
    mute: [[0.05, 0.15]],
    remote: [
      [0.05, 0.16],
      [0.32, 2],
    ],
  };
  const clip = reviewedPcm(pcm, digest, map);
  expect(clip.pcm).toEqual(expected);
  expect([...clip.channels.slice(0, 6)]).toEqual([0, 0, 1, 1, 1, 0]);
  expect(clip.channels[10]).toBe(1);
  expect(clip.channels.length).toBe(32);
});

test("a frozen speaker map cannot be applied to unrelated or invalid audio", () => {
  const pcm = Buffer.alloc(32_000, 60);
  const digest = createHash("sha256").update(pcm).digest("hex");
  const map = { seconds: 1, digest, mute: [], remote: [[0, 1]] };
  for (const change of [
    { seconds: 2 },
    { digest: "another" },
    { remote: [[-1, 1]] },
    { remote: [[0.2, 0.1]] },
    { mute: [[0, 2]] },
    {
      remote: [
        [0, 1],
        [0.5, 1],
      ],
    },
  ]) {
    expect(() =>
      reviewedPcm(Buffer.from(pcm), digest, { ...map, ...change })
    ).toThrow();
  }
});

test("a trailing mute stops at the last sample even when the duration rounds up", () => {
  const pcm = Buffer.alloc(32_002, 60);
  const expected = Buffer.from(pcm).fill(0, 32_000);
  const digest = createHash("sha256").update(expected).digest("hex");
  const clip = reviewedPcm(pcm, digest, {
    seconds: 16_001 / 16_000,
    digest,
    remote: [[0, 2]],
    mute: [[1, 2]],
  });
  expect(clip.pcm.readInt16LE(32_000)).toBe(0);
});
