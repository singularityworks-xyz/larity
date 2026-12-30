import { expect, test } from "bun:test";
import { phraseStages } from "./replay-stages.js";
import { fixtureDigest } from "./speech-fixture.js";

function recording() {
  return {
    digest: fixtureDigest,
    channel: 0,
    cases: [{ id: "hotel", first: 100, phraseEndMs: 10_888 }],
    turns: [
      {
        uid: "private",
        ch: 0,
        revision: 1,
        startMs: 3150,
        durationMs: 9500,
        state: "unresolved",
        attempt: 3,
        text: "private",
      },
      {
        uid: "later",
        ch: 0,
        revision: 1,
        startMs: 12_650,
        durationMs: 900,
        state: "complete",
      },
    ],
    marks: [
      { stage: "confirmed", ch: 1, endSample: 11_100 * 16, at: 11_000 },
      { stage: "confirmed", ch: 0, endSample: 10_919 * 16, at: 11_020 },
      { stage: "confirmed", ch: 0, endSample: 11_100 * 16, at: 11_200 },
      { stage: "confirmed", ch: 0, endSample: 12_650 * 16, at: 13_000 },
      { stage: "flush", ch: 0, endSample: 12_650 * 16, at: 13_030 },
      { stage: "start", uid: "private", revision: 1, at: 13_100 },
      { stage: "finish", uid: "private", revision: 1, at: 13_500 },
    ],
  };
}
test("the first provider final reaching a reviewed phrase can precede the turn flush on a missed warning", () => {
  const row = recording();
  const stages = phraseStages(row);
  expect(stages).toEqual([
    {
      caseId: "hotel",
      state: "unresolved",
      attempts: 3,
      firstFinalMs: 312,
      additionalSpeechWaitMs: 1800,
      bufferMs: 30,
      preparationMs: 70,
      decisionMs: 400,
      decisionFinishedMs: 2612,
    },
  ]);
  expect(JSON.stringify(stages)).not.toContain("private");
});
test("a missing phrase clock, conflicting turns or repeated provider endpoint cannot justify a unique timeline", () => {
  const row = recording();
  row.marks.push({ ...row.marks[2] });
  expect(phraseStages(row)[0].firstFinalMs).toBeUndefined();
  row.turns.push({ ...row.turns[0], uid: "conflict" });
  expect(phraseStages(row)).toEqual([
    { caseId: "hotel", state: "ambiguous_source" },
  ]);
  row.cases[0].phraseEndMs = undefined;
  expect(phraseStages(row)).toEqual([]);
});

test("earlier decisions and marks outside the reviewed channel cannot stand in for a missing turn", () => {
  const row = recording();
  row.turns[0].ch = 1;
  expect(phraseStages(row)).toEqual([
    { caseId: "hotel", state: "missing_source" },
  ]);
  row.digest = "unreviewed";
  expect(phraseStages(row)).toEqual([]);
});
test("a decision predating the phrase cannot be counted as a completed phrase decision", () => {
  const row = recording();
  row.marks.find((m) => m.stage === "start").at = 9500;
  row.marks.find((m) => m.stage === "finish").at = 10_200;
  expect(phraseStages(row)[0].decisionFinishedMs).toBeUndefined();
  expect(phraseStages(row)[0].decisionMs).toBeUndefined();
});

test("only the timer that actually released this turn explains time inside preparation", () => {
  const row = recording();
  const mark = {
    stage: "merger_release",
    uid: "private",
    at: 13_093,
    scheduledMs: 50,
    timerMs: 51,
    queueMs: 7,
  };
  row.marks.push(mark, { ...mark, uid: "later" });
  expect(phraseStages(row)[0].merger).toEqual({
    scheduledMs: 50,
    timerMs: 51,
    queueMs: 7,
  });
  mark.timerMs = 80;
  expect(phraseStages(row)[0].merger).toBeUndefined();
  mark.timerMs = 51;
  row.marks.push({ ...mark });
  expect(phraseStages(row)[0].merger).toBeUndefined();
});
