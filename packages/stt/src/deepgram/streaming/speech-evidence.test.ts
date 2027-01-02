import { expect, test } from "bun:test";
import { SampleClock } from "./sample-clock";
import { SpeechEvidenceBuffer } from "./speech-evidence";

const word = { word: "one", start: 0, end: 0.032, confidence: 0.8 };

test("sample offsets follow capture gaps and never round an exclusive end across the gap", () => {
  const clock = new SampleClock();
  clock.sentFrame(3, 512);
  clock.sentFrame(9, 512);
  const buffer = new SpeechEvidenceBuffer();
  buffer.append(
    "one two",
    [word, { ...word, start: 0.032, end: 0.064, word: "two" }],
    clock
  );
  expect(
    buffer.snapshot().parts[0]?.words.map((w) => [w.startSample, w.endSample])
  ).toEqual([
    [1536, 2048],
    [4608, 5120],
  ]);
});

test("missing records, malformed offsets and overflow are explicitly incomplete", () => {
  for (const words of [
    undefined,
    [],
    [{ ...word, start: -1 }],
    [{ ...word, confidence: Number.NaN }],
    new Array(257).fill(word),
  ]) {
    const buffer = new SpeechEvidenceBuffer();
    buffer.append("one", words, new SampleClock());
    expect(buffer.snapshot().complete).toBe(false);
    expect(buffer.snapshot().parts[0]?.words.length).toBeLessThanOrEqual(256);
  }
  const many = new SpeechEvidenceBuffer();
  for (let i = 0; i < 50; i++) {
    many.append("one", [word], new SampleClock());
  }
  expect(many.snapshot().parts).toHaveLength(32);
  expect(many.snapshot().complete).toBe(false);
});
