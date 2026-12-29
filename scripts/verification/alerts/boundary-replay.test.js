import { expect, test } from "bun:test";
import { context } from "../../../packages/meeting-mode/src/analysis/live/live-decision.fixture";
import { replayBoundary } from "./boundary-replay.js";

function recorded(transcript, start, raw) {
  const words = transcript.split(" ").map((formatted, i) => ({
    formatted,
    raw: raw && formatted.startsWith("$") ? raw : formatted,
    confidence: 0.98,
    speaker: 0,
    startSample: start * 16_000 + i * 800,
    endSample: start * 16_000 + (i + 1) * 800,
  }));
  return {
    result: {
      type: "stt_final",
      isFinal: true,
      sessionId: "s",
      start,
      duration: 1,
      transcript,
      ts: 0,
      diarizationIndex: 0,
      channel: 0,
      confidence: 0.95,
    },
    evidence: { complete: true, parts: [{ text: transcript, words }] },
  };
}
const risk = {
  kind: "self_contradiction",
  severity: "high",
  confidence: 0.99,
  claim: 0,
  ref: 1,
  comparison: {
    priorClause: 0,
    attribute: "price",
    quantity: "supported",
    scope: "same",
    period: "same_event",
    conditions: "same",
    priorStatus: "settled",
    currentStatus: "repudiation",
    relation: "incompatible",
  },
};
function replay() {
  const prior = recorded("We agreed to $1,000.", 0);
  const later = recorded("We now require $41,400.", 3, "1400");
  const clean = recorded("We now require $1,400.", 3);
  const prompts = [];
  const input = {
    sessionId: "s",
    viewers: ["ada", "ben"],
    speakers: { 0: context().speaker },
    finals: [
      prior,
      {
        ...later,
        corrected: {
          transcript: clean.result.transcript,
          evidence: clean.evidence,
        },
      },
    ],
    invoke: (prompt) => {
      prompts.push(prompt);
      return Promise.resolve({
        text: JSON.stringify({ risks: prompts.length % 2 === 0 ? [risk] : [] }),
        promptTokens: 1,
        completionTokens: 1,
      });
    },
  };
  return { input, prompts };
}

test("fixed decision replay isolates formatting loss and retains recipient boundaries through the queue", async () => {
  const { input, prompts } = replay();
  const before = await replayBoundary({ ...input, stage: "finals" });
  expect(before.alerts).toHaveLength(0);
  expect(before.evaluations.map((e) => e.incomplete)).toEqual([false, true]);
  const after = await replayBoundary({ ...input, stage: "corrected" });
  expect(after.evaluations.map((e) => e.history)).toEqual([[], ["s:0"]]);
  expect(prompts[0]).toBe(prompts[2]);
  expect(prompts[0]).not.toContain("require");
  expect(prompts[1]).toContain("$41,400");
  expect(prompts[3]).toContain("$1,400");
  expect(after.alerts).toHaveLength(1);
  const [alert] = after.alerts;
  expect(alert.surfaceReason).toContain("$1,400");
  expect(after.views[0].selected).toEqual([alert.id]);
  expect(after.views[1].queued).toEqual([]);
  const events = [
    alert,
    alert,
    {
      type: "alert_retracted",
      id: alert.id,
      sessionId: "s",
      targetUserId: "ada",
    },
    alert,
  ];
  const replayed = await replayBoundary({ ...input, stage: "events", events });
  expect(replayed.views.map((v) => v.queued)).toEqual([[], []]);
  expect(replayed.releaseEvidence).toBe(false);
});

test("claim injection excludes future history and rejects stale revisions and foreign finals", async () => {
  const { input } = replay();
  const [prior] = context().recentUtterances;
  const next = { ...prior, utteranceId: "s:1", timestamp: 0 };
  const result = await replayBoundary({
    ...input,
    stage: "claims",
    turns: [prior, next],
  });
  expect(result.evaluations[1].history).toEqual([]);
  expect(result.alerts).toHaveLength(0);
  await expect(
    replayBoundary({ ...input, stage: "claims", turns: [prior, prior] })
  ).rejects.toThrow("Stale");
  await expect(
    replayBoundary({ ...input, stage: "finals", sessionId: "foreign" })
  ).rejects.toThrow("meeting");
});

test("two revisions of a supported project cap select one current issue even when older deliveries arrive late", async () => {
  const { input } = replay();
  const finals = [
    recorded("The Atlas cap is $50 per day.", 0),
    recorded("Atlas now requires $200 per day.", 3),
    recorded("Atlas now requires $100 per day.", 6),
  ];
  let calls = 0;
  const result = await replayBoundary({
    ...input,
    stage: "finals",
    finals,
    invoke: () =>
      Promise.resolve({
        text: JSON.stringify({ risks: calls++ ? [risk] : [] }),
        promptTokens: 1,
        completionTokens: 1,
      }),
  });
  expect(result.alerts).toHaveLength(2);
  const [first, latest] = result.alerts;
  expect(first.id).not.toBe(latest.id);
  expect(result.views[0].queued).toEqual([latest.id]);
  expect(result.views[1].queued).toEqual([]);
  expect(latest.issue.id).toBe(first.issue.id);
  const retry = await replayBoundary({
    ...input,
    stage: "events",
    events: [latest, first, latest],
  });
  expect(retry.views[0].queued).toEqual([latest.id]);
});

test("two projects with identical numbers remain separate even on the same speaker and day", async () => {
  const { input } = replay();
  const finals = [
    recorded("Atlas cap is $50 per day.", 0),
    recorded("Harbor cap is $50 per day.", 3),
    recorded("Atlas requires $200 per day.", 6),
    recorded("Harbor requires $200 per day.", 9),
  ];
  let calls = 0;
  const result = await replayBoundary({
    ...input,
    stage: "finals",
    finals,
    invoke: () => {
      const ref = ++calls - 2;
      return Promise.resolve({
        text: JSON.stringify({ risks: ref > 0 ? [{ ...risk, ref }] : [] }),
        promptTokens: 1,
        completionTokens: 1,
      });
    },
  });
  expect(result.views[0].queued).toHaveLength(2);
  expect(result.alerts[0].issue.id).not.toBe(result.alerts[1].issue.id);
});
