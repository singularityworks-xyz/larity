import { expect, test } from "bun:test";
import { analysis, fixture, utterance } from "../engine-live.fixture";
import type { AnalysisStore, Receipt, StoredAnalysis } from "./checkpoints";
import type { LiveAnalysis, LiveAnalyzer } from "./live-analyzer";
import { reviewFindings } from "./review";
import { LiveRevisions } from "./revisions";

const empty: LiveAnalysis = {
  classification: null,
  response: null,
  responses: [],
  promptTokens: 0,
  completionTokens: 0,
};
const receipt: Receipt = {
  id: "partial",
  claimIndex: 0,
  category: "policy_violation",
};
const sample = analysis().response;
if (!sample) {
  throw new Error("Missing test response");
}
const risk = {
  ...sample,
  alertType: "policy_violation" as const,
  claimIndex: 0,
  routing: "shared" as const,
  targetUserId: undefined,
};
function turn(
  n: number,
  patch: Partial<StoredAnalysis["checkpoint"]> = {}
): StoredAnalysis {
  const text =
    n === 1
      ? "We offer Atlas an 18% discount."
      : "Correction, offer Atlas a 17% discount.";
  return {
    utterance: { ...utterance(n, text), channel: 0 },
    checkpoint: { version: 1, attempt: 1, state: "deferred", ...patch },
  };
}
function missed() {
  return turn(1, { reason: "delivery", outcome: { undelivered: [receipt] } });
}
function projection(row: StoredAnalysis) {
  const { utterance: t, checkpoint: analysis } = row;
  return reviewFindings(
    [
      {
        turnId: t.utteranceId,
        analysis,
        speaker: t.speaker,
        channel: 0,
        offsetSamples: BigInt(t.startOffset * 16_000),
      },
    ],
    "ada"
  );
}
async function resume(
  rows: StoredAnalysis[],
  analyze: LiveAnalyzer["analyze"],
  reject = false
) {
  const store: AnalysisStore = {
    load: async () => structuredClone(rows),
    save: (turn, next) => {
      const row = rows.find(
        (r) => r.utterance.utteranceId === turn.utteranceId
      );
      if (!row || reject) {
        return Promise.resolve(false);
      }
      const { state, attempt, reason } = row.checkpoint;
      if (
        !["pending", "deferred"].includes(state) ||
        attempt > next.attempt ||
        (attempt === next.attempt && reason !== "recovering")
      ) {
        return Promise.resolve(false);
      }
      row.checkpoint = structuredClone(next);
      return Promise.resolve(true);
    },
  };
  const f = fixture({ grouped: true, analyze }, { analysisStore: store });
  await f.engine.resumeAnalysis("live-test");
  await f.engine.waitForIdle("live-test");
  f.engine.closeAll();
  return f;
}
test("a provider retry reserves its attempt before inference and a lost last attempt stays incomplete", async () => {
  const row = turn(1);
  const attempts: number[] = [];
  const f = await resume([row], () => {
    attempts.push(row.checkpoint.attempt);
    return Promise.resolve({ ...empty, incomplete: true });
  });
  expect(f.contexts).toHaveLength(2);
  expect(attempts).toEqual([2, 3]);
  expect(row.checkpoint).toMatchObject({ state: "unresolved", attempt: 3 });
  const interrupted = turn(1, { attempt: 3, reason: "recovering" });
  const next = await resume([interrupted], async () => empty);
  expect(next.contexts).toHaveLength(0);
  expect(interrupted.checkpoint).toMatchObject({
    state: "unresolved",
    attempt: 3,
    reason: "retry_limit",
  });
});
test("a rejected attempt cannot invoke the model or relay a warning", async () => {
  const row = turn(1);
  const f = await resume(
    [row],
    async () => ({ ...empty, responses: [{ ...risk, severity: "critical" }] }),
    true
  );
  expect(f.contexts).toHaveLength(0);
  expect(f.alerts).toEqual([]);
  expect(row.checkpoint.state).toBe("deferred");
});
test("a missing original receipt cannot confirm a withdrawal during restart", async () => {
  const original = turn(1, { state: "pending", attempt: 0 });
  const correction = turn(8, {
    reason: "withdrawal",
    outcome: {
      withdrawalPending: true,
      corrections: [
        { utteranceId: original.utterance.utteranceId, claimIndex: 0 },
      ],
    },
  });
  const f = await resume([original, correction], async () => empty);
  expect(f.removed).toEqual([]);
  expect(correction.checkpoint.outcome?.withdrawalPending).toBe(true);
  expect(projection(correction).incomplete).toBe(true);
});
test("a partially delivered warning needs an acknowledged replacement before retraction", async () => {
  const first = missed();
  const next = turn(8);
  const f = await resume([first, next], async (context) =>
    context.correctionCandidates?.length
      ? {
          ...empty,
          responses: [risk],
          corrections: context.correctionCandidates,
        }
      : empty
  );
  expect(f.alerts.map((a) => a.triggerUtteranceId)).toEqual([
    next.utterance.utteranceId,
  ]);
  expect(f.removed.map((a) => a.id)).toEqual(["partial"]);
});
test("an omitted failed delivery remains incomplete on replay and for legacy recovered rows", async () => {
  const first = missed();
  const old = missed();
  old.checkpoint.state = "recovered";
  await resume([first], async () => empty);
  expect(first.checkpoint.state).toBe("unresolved");
  expect(projection(first).incomplete).toBe(true);
  expect(projection(old).incomplete).toBe(true);
});
test("a failed private route cannot be retried as a shared warning", async () => {
  const first = turn(1, {
    reason: "delivery",
    outcome: {
      undelivered: [
        { ...receipt, category: "risky_commitment", targetUserId: "ada" },
      ],
    },
  });
  const f = await resume([first], async () => ({
    ...empty,
    responses: [{ ...risk, severity: "critical" }],
  }));
  expect(f.alerts).toEqual([]);
  expect(first.checkpoint.state).toBe("unresolved");
});

test("a withdrawal can replay from its own verified receipt when the original checkpoint was interrupted", async () => {
  const first = turn(1, { state: "pending", attempt: 0 });
  const correction = turn(8, { reason: "withdrawal" });
  const source = first.utterance.utteranceId;
  const target = { utteranceId: source, claimIndex: 0 };
  const originalReceipt = {
    ...receipt,
    category: "risky_commitment" as const,
    targetUserId: "ada",
  };
  const before = new LiveRevisions();
  before.restore({
    ...first,
    checkpoint: {
      ...first.checkpoint,
      outcome: { delivered: [originalReceipt] },
    },
  });
  before.restore({
    ...correction,
    checkpoint: {
      ...correction.checkpoint,
      outcome: { corrections: [target], withdrawalPending: true },
    },
  });
  correction.checkpoint.outcome = before.snapshot(
    correction.utterance.utteranceId
  );
  before.close();
  const f = await resume([first, correction], async () => empty);
  expect(f.removed.map((a) => [a.id, a.targetUserId])).toEqual([
    ["partial", "ada"],
  ]);
  expect(correction.checkpoint.outcome?.withdrawalPending).toBeUndefined();
});

test("a private partial receipt cannot be widened by a shared replacement on another turn", async () => {
  const first = turn(1, {
    reason: "delivery",
    outcome: {
      undelivered: [
        { ...receipt, category: "risky_commitment", targetUserId: "ada" },
      ],
    },
  });
  const next = turn(8);
  const f = await resume([first, next], async (context) =>
    context.correctionCandidates?.length
      ? {
          ...empty,
          responses: [risk],
          corrections: context.correctionCandidates,
        }
      : empty
  );
  expect(f.alerts).toEqual([]);
  expect(f.removed).toEqual([]);
  expect(next.checkpoint.state).toBe("unresolved");
});
test("a missing route on one claim does not discard an independent verified sibling", async () => {
  const first = missed();
  first.utterance.text += " We also promise free installation.";
  await resume([first], async () => ({
    ...empty,
    responses: [{ ...risk, claimIndex: 1 }],
  }));
  expect(projection(first).incomplete).toBe(true);
  expect(projection(first).findings).toHaveLength(1);
});

test("one valid target cannot settle a withdrawal that also lost its second speaker assignment", async () => {
  const first = turn(1, {
    state: "complete",
    outcome: { delivered: [receipt] },
  });
  const lost = { ...receipt, id: "lost" };
  const second = turn(2, { state: "complete", outcome: { delivered: [lost] } });
  second.utterance.speaker = { ...second.utterance.speaker, confidence: 0 };
  second.utterance.text = "Offer Atlas free support.";
  const routes = [
    { ...receipt, utteranceId: first.utterance.utteranceId },
    { ...lost, utteranceId: second.utterance.utteranceId },
  ];
  const correction = turn(8, {
    reason: "withdrawal",
    outcome: {
      withdrawalPending: true,
      corrections: routes.map(({ utteranceId, claimIndex }) => ({
        utteranceId,
        claimIndex,
      })),
      withdrawalRoutes: routes,
    },
  });
  correction.utterance.text =
    "Correction: give Atlas an 8% discount and withdraw free support.";
  const f = await resume([first, second, correction], async () => empty);
  expect(f.removed.map((a) => a.id)).toEqual([receipt.id]);
  expect(f.contexts).toHaveLength(0);
  expect(correction.checkpoint.outcome?.withdrawalRoutes).toEqual(routes);
  expect(correction.checkpoint.state).toBe("unresolved");
  expect(correction.checkpoint.outcome?.withdrawalPending).toBe(true);
  expect(projection(correction).incomplete).toBe(true);
});

// IDs issued before restart for the same guardrail and claim, while private.
const priorPrivate = (id: string): Receipt => ({
  id,
  claimIndex: 0,
  category: "risky_commitment",
  targetUserId: "ada",
});
const reclassified = {
  ...risk,
  severity: "critical" as const,
  evidenceId: "constraint:preloaded-guardrail-dates",
  guardrail: {
    id: "dates",
    name: "Delivery dates",
    clientId: null,
    severity: "BLOCK" as const,
    ruleType: "CUSTOM",
    scope: "organization" as const,
  },
};

test("a restored cross-turn rule keeps its original audience even for review-only history", async () => {
  const prior = priorPrivate("alert_Xj-dcm6RwIetNiOd4eKHJcVy");
  for (const outcome of [
    { delivered: [prior] },
    { findings: [{ ...prior, description: "Private finding" }] },
    { undelivered: [prior] },
  ]) {
    const old = turn(1, { state: "recovered", outcome });
    const edit = turn(8);
    const f = await resume([old, edit], async (context) => ({
      ...empty,
      corrections: context.correctionCandidates,
      responses: [
        { ...reclassified, claimIndex: 1 },
        {
          ...reclassified,
          guardrail: { ...reclassified.guardrail, id: "approval" },
          evidenceId: "constraint:preloaded-guardrail-approval",
          claimIndex: 1,
        },
      ],
    }));
    expect(f.alerts.map((a) => a.guardrail?.id)).toEqual(["approval"]);
    expect(f.removed).toEqual([]);
    expect(edit.checkpoint.outcome?.corrections).toBeUndefined();
    expect(edit.checkpoint).toMatchObject({
      state: "unresolved",
      reason: "replacement_audience",
      outcome: { delivered: [{ id: f.alerts[0]?.id }] },
    });
    const saved = structuredClone(edit.checkpoint);
    const restarted = await resume([old, edit], async (context) => ({
      ...empty,
      corrections: context.correctionCandidates,
    }));
    expect(restarted.contexts).toHaveLength(0);
    expect(restarted.alerts).toEqual([]);
    expect(restarted.removed).toEqual([]);
    expect(edit.checkpoint).toEqual(saved);
  }
});

test("a revoked speaker's historical receipt blocks escalation without authorizing delivery", async () => {
  const prior = priorPrivate("alert_Xj-dcm6RwIetNiOd4eKHJcVy");
  for (const outcome of [{ delivered: [prior] }, { undelivered: [prior] }]) {
    const row = turn(1, { reason: "delivery", outcome });
    row.utterance.speaker = {
      ...row.utterance.speaker,
      userId: undefined,
      type: "EXTERNAL",
      confidence: 0,
    };
    const f = await resume([row], () =>
      Promise.resolve({ ...empty, responses: [reclassified] })
    );
    expect(f.alerts).toEqual([]);
    expect(row.checkpoint.outcome).toMatchObject(outcome);
    if (outcome.undelivered) {
      expect(row.checkpoint.state).toBe("unresolved");
    }
  }
});

test("withholding a reclassified replacement keeps the original warning active", async () => {
  const prior = priorPrivate("alert_rk-zUHYykCv7LJduETo7NR07");
  for (const outcome of [
    { findings: [{ ...prior, description: "Private finding" }] },
    { delivered: [prior] },
    { undelivered: [prior] },
  ]) {
    const old = turn(1, {
      state: "complete",
      outcome: { delivered: [priorPrivate("old")] },
    });
    const edit = turn(8, { reason: "incomplete", outcome });
    const f = await resume([old, edit], (context) =>
      Promise.resolve({
        ...empty,
        responses: [reclassified],
        corrections: context.correctionCandidates,
      })
    );
    expect(f.alerts).toEqual([]);
    expect(f.removed).toEqual([]);
    expect(edit.checkpoint.outcome?.corrections).toBeUndefined();
    expect(edit.checkpoint.state).toBe("unresolved");
  }
});
