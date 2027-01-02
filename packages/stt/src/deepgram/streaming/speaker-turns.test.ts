import { expect, test } from "bun:test";
import { streamingOptions } from "./connect-policy";
import { speakerTurns } from "./speaker-turns";

test("English, Hindi and code-switched turns preserve speaker changes and word timing", () => {
  const words = ["Proceed.", "नहीं।", "Hold", "करो।"].map((word, i) => ({
    word,
    start: i / 4,
    end: (i + 1) / 4,
    speaker: [0, 1, 0, 0][i],
    confidence: 0.98,
  }));
  const turns = speakerTurns(
    { words, confidence: 0.97, transcript: "Proceed. नहीं। Hold करो।" },
    0,
    1
  );
  expect(turns.map((x) => [x.text, x.speaker, x.start, x.duration])).toEqual([
    ["Proceed.", 0, 0, 0.25],
    ["नहीं।", 1, 0.25, 0.25],
    ["Hold करो।", 0, 0.5, 0.5],
  ]);
  expect(streamingOptions(1).language).toBe("multi");
});
test("single-speaker smart formatting stays intact", () => {
  expect(
    speakerTurns(
      {
        transcript: "₹5,000",
        confidence: 1,
        words: [{ word: "five", speaker: 2, start: 0, end: 1, confidence: 1 }],
      },
      0,
      1
    )[0]?.text
  ).toBe("₹5,000");
});

test("single-speaker timing excludes provider padding", () => {
  const [turn] = speakerTurns(
    {
      transcript: "Proceed.",
      confidence: 0.99,
      words: [
        { word: "proceed", start: 1, end: 1.5, speaker: 0, confidence: 0.99 },
      ],
    },
    0,
    3.2
  );
  expect(turn).toMatchObject({ start: 1, duration: 0.5, text: "Proceed." });
});

test("the English-only verification profile changes language on both streams and leaves diarization intact", () => {
  for (const channel of [0, 1]) {
    expect(streamingOptions(channel, "en")).toEqual({
      ...streamingOptions(channel, "multi"),
      language: "en",
    });
  }
});

test("unassigned words after a named voice stay anonymous on the live stream", () => {
  const words = ["Yes.", "No."].map((word, i) => ({
    word,
    confidence: 1,
    start: i,
    end: i + 1,
    speaker: i ? undefined : 1,
  }));
  const turns = speakerTurns(
    { words, transcript: "Yes. No.", confidence: 1 },
    0,
    2
  );
  expect(turns.map((t) => [t.text, t.speaker])).toEqual([
    ["Yes.", 1],
    ["No.", -1],
  ]);
});
