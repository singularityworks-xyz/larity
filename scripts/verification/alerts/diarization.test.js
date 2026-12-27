import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  scoreAssignment,
  scoreDiarization,
  scoreNamedSpeech,
  scoreSpeakerReplay,
} from "./diarization.js";

function fixture(labels) {
  const pcm = Buffer.alloc(32_000 * labels.length, 3);
  const digest = createHash("sha256").update(pcm).digest("hex");
  const report = {
    profile: "reviewed-meeting",
    digest,
    cases: [{ first: 47 }],
    turns: labels.flatMap((label, i) =>
      label === null
        ? []
        : [
            {
              uid: "private",
              revision: 1,
              startMs: 1504 + i * 1000,
              durationMs: 1000,
              ch: 1,
              text: "secret text",
              diarization: [label],
            },
          ]
    ),
  };
  const gallery = {
    sampleIntervalMs: 200,
    edgeExclusionMs: 100,
    minRms: 328,
    periods: [
      [0, 2, "A"],
      [2, 4, "B"],
    ],
  };
  return { pcm, report, gallery };
}
test("a global one-to-one match handles permutations, speaker splits and a merged voice", () => {
  const input = fixture([1002, 1001, 1002, 1002]);
  const result = scoreDiarization(input);
  expect(result).toMatchObject({
    voicedMs: 4000,
    coveredMs: 4000,
    correctMs: 3000,
    confusedMs: 1000,
    uncoveredMs: 0,
  });
  expect(result.bySpeaker.A.matched).toBe(1001);
  expect(result.bySpeaker.B.matched).toBe(1002);
  expect(JSON.stringify(result)).not.toContain("private");
  expect(JSON.stringify(result)).not.toContain("secret");
});
test("a confirmed cluster is scored against its declared speaker without optimistically relabeling it", () => {
  const report = scoreDiarization(fixture([1002, 1001, 1002, 1002]));
  expect(scoreAssignment(report, "A", 1002)).toEqual({
    assignedMs: 3000,
    correctMs: 1000,
    incorrectMs: 2000,
    missedMs: 1000,
    precision: 0.333_33,
    recall: 0.5,
  });
  expect(scoreAssignment(report, "B", null)).toMatchObject({
    assignedMs: 0,
    missedMs: 2000,
    precision: null,
    recall: 0,
  });
  expect(() => scoreAssignment(report, "C", 1001)).toThrow();
});
test("silence, uncertain overlap and missing turns cannot inflate coverage", () => {
  const input = fixture([1002, null, 1003, 1003]);
  input.pcm.fill(0, 96_000);
  input.report.digest = createHash("sha256").update(input.pcm).digest("hex");
  const turn = input.report.turns[0];
  input.report.turns.push(
    { ...turn, revision: 2 },
    { ...turn, startMs: 3504, diarization: [1004] }
  );
  const r = scoreDiarization(input);
  expect(r).toMatchObject({
    voicedMs: 3000,
    coveredMs: 1000,
    overlapMs: 1000,
    uncoveredMs: 1000,
    correctMs: 1000,
  });
  expect(r.bySpeaker.B.matched).toBeNull();
});
test("reject a mismatched recording or overlapping reference periods", () => {
  const input = fixture([1000, 1000, 1001, 1001]);
  expect(() =>
    scoreDiarization({ ...input, pcm: Buffer.alloc(32_000) })
  ).toThrow();
  input.gallery.periods[1][0] = 1;
  expect(() => scoreDiarization(input)).toThrow();
});

test("named coverage uses the latest actual assignments without changing anonymous scoring", () => {
  const input = fixture([1000, 1000, 1000, 1001]);
  input.report.turns.forEach((t, i) => {
    t.uid = String(i);
    t.namedIndex = i === 1 ? 1000 : null;
  });
  input.report.turns.unshift({
    ...input.report.turns[0],
    revision: 2,
    namedIndex: 1000,
  });
  const nominal = scoreAssignment(scoreDiarization(input), "A", 1000);
  const applied = scoreAssignment(scoreNamedSpeech(input), "A", 1000);
  expect(applied).toMatchObject({
    correctMs: 2000,
    incorrectMs: 0,
    precision: 1,
    recall: 1,
  });
  expect(nominal.incorrectMs).toBe(1000);
  expect(scoreAssignment(scoreNamedSpeech(input), "B", 1001).missedMs).toBe(
    2000
  );
  expect(() => scoreNamedSpeech(fixture([1000, 1000, 1000, 1001]))).toThrow();
  input.report.turns[0].namedIndex = 1001;
  expect(() => scoreNamedSpeech(input)).toThrow();
});

test("a delivery pass cannot hide a missing introduction or relabel a contested cluster", () => {
  const input = fixture([1000, 1000, 1000, 1001]);
  input.report.turns.forEach((t, i) => {
    t.uid = String(i);
    t.namedIndex = i === 0 || i === 2 ? 1000 : null;
  });
  input.report.names = {
    deliveryPassed: false,
    unexpected: 0,
    observations: [
      { index: 1000, accepted: true, persisted: true, channels: [] },
      { index: null, accepted: false, persisted: false, channels: [] },
    ],
  };
  const evidence = scoreSpeakerReplay(input, ["A", "B"]);
  expect(evidence.assignments[0].actual).toMatchObject({
    correctMs: 1000,
    incorrectMs: 1000,
    missedMs: 1000,
    precision: 0.5,
    recall: 0.5,
  });
  expect(evidence.assignments[1].actual).toMatchObject({
    missedMs: 2000,
    precision: null,
    recall: 0,
  });
  expect(JSON.stringify(evidence)).not.toContain("secret");
  expect(() => scoreSpeakerReplay(input, ["A", "A"])).toThrow();
  expect(() => scoreSpeakerReplay(input, ["A"])).toThrow();
  expect(() => scoreSpeakerReplay(input, ["A", "C"])).toThrow();
});
