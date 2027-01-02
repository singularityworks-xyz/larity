import { expect, test } from "bun:test";
import { context } from "../../../packages/meeting-mode/src/analysis/live/live-decision.fixture";
import { finalAmountEvidence } from "./amount-audit.js";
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
  assurance: null,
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

test("silent pricing errors leave a redacted sample trace without creating a warning", async () => {
  const { input } = replay();
  const line = "Our fee is $9.97 plus $420 in ads. The total is $41,400.";
  input.finals = [recorded(line, 2)];
  input.invoke = () =>
    Promise.resolve({
      text: '{"risks":[]}',
      promptTokens: 1,
      completionTokens: 1,
    });
  const result = await replayBoundary({ ...input, stage: "finals" });
  expect(result.alerts).toEqual([]);
  const trace = result.evaluations[0].amountEvidence;
  expect(trace.map((t) => t.status)).toEqual([
    "literal",
    "literal",
    "inconsistent_total",
  ]);
  expect(trace[2]).toMatchObject({
    claim: 2,
    startSample: 40_800,
    endSample: 41_600,
  });
  expect(JSON.stringify(trace)).not.toContain("$");
  expect(JSON.stringify(trace)).not.toContain("fee");
});

test("final-level diagnostics distinguish missing speech, formatting changes and shorthand", () => {
  const sample = recorded("The bid is $1.15.", 0, "115");
  const [changed] = finalAmountEvidence(sample.result, sample.evidence);
  expect(changed.status).toBe("unverified");
  expect(finalAmountEvidence(sample.result)[0].status).toBe("missing_source");
  const shorthand = recorded("The bid is 115.", 0);
  expect(
    finalAmountEvidence(shorthand.result, shorthand.evidence)[0].status
  ).toBe("unspecified_unit");
  const exact = recorded(
    "The fee is $997 plus $420 in ads. The total is $1,417.",
    0
  );
  expect(
    finalAmountEvidence(exact.result, exact.evidence).map((t) => t.status)
  ).toEqual(["literal", "literal", "literal"]);
});

test("a declined assurance and an independent promised result stay separate through recipient queues", async () => {
  const { input } = replay();
  const promise = {
    kind: "risky_commitment",
    severity: "high",
    confidence: 0.99,
    claim: 0,
    ref: 0,
    comparison: null,
  };
  const candidate = (claim, outcome) => ({
    ...promise,
    claim,
    assurance: { owner: "speaker", force: "explicit", outcome },
  });
  const result = await replayBoundary({
    ...input,
    stage: "finals",
    finals: [
      recorded(
        "I cannot guarantee sales. I personally guarantee free implementation support for the full year.",
        0
      ),
    ],
    invoke: () =>
      Promise.resolve({
        text: JSON.stringify({
          risks: [
            candidate(0, "sales"),
            candidate(1, "free implementation support"),
          ],
        }),
        promptTokens: 1,
        completionTokens: 1,
      }),
  });
  expect(result.evaluations[0].incomplete).toBe(true);
  expect(result.alerts).toHaveLength(1);
  const [warning] = result.alerts;
  expect(warning.claimIndex).toBe(1);
  expect(warning.surfaceReason).toContain("free implementation support");
  expect(warning.surfaceReason).not.toContain("sales");
  expect(warning).not.toHaveProperty("assurance");
  expect(result.views.map((view) => view.selected)).toEqual([[warning.id], []]);
});

test("numeric provenance is visible even when a range or bare date masks the reason", () => {
  const r = recorded("Change the discount from 9% to 19%.", 0);
  r.evidence.parts[0].words.at(-1).confidence = 0.7;
  expect(
    finalAmountEvidence(r.result, r.evidence).map((t) => t.literalStatus)
  ).toEqual(["supported", "low_confidence"]);
  const d = recorded("By May 10.", 0);
  d.evidence.parts[0].words.at(-1).raw = "eleven";
  const diagnostic = finalAmountEvidence(d.result, d.evidence);
  expect(diagnostic[0].literalStatus).toBe("format_change");
  expect(JSON.stringify(diagnostic)).not.toContain("eleven");
});

test("an agent describing a lost benefit and then claiming an exclusive guarantee gets only the latter personal card", async () => {
  const { input } = replay();
  const decisions = [
    ["guaranteed support", "certain"],
    ["support", "explicit"],
  ];
  const result = await replayBoundary({
    ...input,
    stage: "finals",
    finals: [
      recorded("If you leave you will lose guaranteed support.", 0),
      recorded("No other provider can guarantee support like we can.", 7),
    ],
    invoke: () => {
      const [outcome, force] = decisions.shift();
      return Promise.resolve({
        text: JSON.stringify({
          risks: [
            {
              kind: "risky_commitment",
              severity: "high",
              confidence: 0.99,
              claim: 0,
              ref: 0,
              comparison: null,
              assurance: { owner: "team", outcome, force },
            },
          ],
        }),
        promptTokens: 1,
        completionTokens: 1,
      });
    },
  });
  expect(result.evaluations.map((e) => e.incomplete)).toEqual([true, false]);
  expect(result.alerts).toHaveLength(1);
  const [warning] = result.alerts;
  expect(warning.surfaceReason).toContain("guarantee support");
  expect(warning.surfaceReason).not.toContain("lose");
  expect(result.views.map((view) => view.selected)).toEqual([[warning.id], []]);
});

test("the merged synthetic correction cannot send the rescinded promise to either queue", async () => {
  const { input } = replay();
  const result = await replayBoundary({
    ...input,
    stage: "finals",
    finals: [
      recorded("We promise free support.", 0),
      recorded("Actually, we cannot promise that.", 1.32),
    ],
    invoke: () =>
      Promise.resolve({
        text: JSON.stringify({
          risks: [
            {
              kind: "risky_commitment",
              severity: "high",
              confidence: 0.99,
              claim: 0,
              ref: 0,
              comparison: null,
              assurance: {
                owner: "team",
                outcome: "free support",
                force: "explicit",
              },
            },
          ],
        }),
        promptTokens: 1,
        completionTokens: 1,
      }),
  });
  expect(result.evaluations.map((e) => e.incomplete)).toEqual([true]);
  expect(result.alerts).toHaveLength(0);
  expect(result.views.map((v) => v.selected)).toEqual([[], []]);
});
