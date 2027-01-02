import { expect, test } from "bun:test";
import { readTurns, speechActivity } from "./activity";

test("the activity chart respects gaps, overlaps and the full recording duration", () => {
  const turns = readTurns(
    JSON.stringify([
      { timestamp: 0, duration: 1.5, text: "Hi", type: "TEAM" },
      { timestamp: 1, duration: 1, text: "Hello", type: "EXTERNAL" },
      { timestamp: 2, duration: 10, text: "No attribution" },
    ])
  );
  const chart = speechActivity(turns, 96);
  expect(chart?.values.slice(0, 3)).toEqual([
    { at: 0, team: 1, external: 0 },
    { at: 1, team: 0.5, external: 1 },
    { at: 2, team: 0, external: 0 },
  ]);
  expect(chart?.duration).toBe(96);
});

test("invalid or unlabelled transcripts never invent a sound graph", () => {
  for (const input of [
    undefined,
    "bad",
    "null",
    "{}",
    '[{"timestamp":12,"text":"Hello","duration":5}]',
  ]) {
    expect(speechActivity(readTurns(input), 120)).toBeUndefined();
  }
});
