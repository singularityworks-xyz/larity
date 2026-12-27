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
