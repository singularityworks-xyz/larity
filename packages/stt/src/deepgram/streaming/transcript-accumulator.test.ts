import { expect, test } from "bun:test";
import { TranscriptAccumulator } from "./transcript-accumulator";

function feed(
  acc: TranscriptAccumulator,
  text: string,
  start: number,
  duration = 4
) {
  acc.append({ text, start, duration, diarizationIndex: 0, confidence: 0.91 });
  return acc.boundary();
}
test("releases a completed clause before the speaker stops, once", () => {
  const acc = new TranscriptAccumulator();
  expect(feed(acc, "We can ship the full order tomorrow.", 0)).toBe("sentence");
  expect(acc.flush()?.text).toBe("We can ship the full order tomorrow.");
  expect(acc.flush()).toBeNull();
});
test("keeps fragments and a pending qualifier together", () => {
  const acc = new TranscriptAccumulator();
  expect(feed(acc, "If you can obtain the final approval,", 0)).toBeUndefined();
  expect(feed(acc, "then it will be safe to proceed.", 4)).toBe("sentence");
  expect(acc.flush()?.duration).toBe(8);
});
test("bounds uninterrupted speech at confirmed segments without losing words", () => {
  const acc = new TranscriptAccumulator();
  const turns: ReturnType<TranscriptAccumulator["flush"]>[] = [];
  for (let i = 0; i < 60; i += 4) {
    if (feed(acc, "we are still talking", i)) {
      turns.push(acc.flush());
    }
  }
  expect(turns).toHaveLength(5);
  expect(turns.map((t) => t?.start)).toEqual([0, 12, 24, 36, 48]);
  expect(
    turns.every(
      (t) =>
        t?.duration === 12 &&
        t.text ===
          "we are still talking we are still talking we are still talking"
    )
  ).toBe(true);
});

test("a dangling conjunction delays the duration fallback to a confirmed segment at 14 seconds", () => {
  const acc = new TranscriptAccumulator();
  expect(feed(acc, "we have the budget but", 0, 11)).toBeUndefined();
  expect(feed(acc, "we will reconsider if", 11, 3)).toBe("duration");
  expect(acc.flush()?.text).toBe(
    "we have the budget but we will reconsider if"
  );
});
