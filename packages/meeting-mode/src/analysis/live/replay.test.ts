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

test("minute 25 correction after 80 unrelated warnings preserves the other project and audience on two restarts", async () => {
  for (const specific of [true, false]) {
    const rows = Array.from({ length: 82 }, (_, i) => {
      const id = ["Atlas", "Sol"][i] ?? `other-${i}`;
      const text =
        i < 2
          ? `We guarantee Friday delivery for ${id}.`
          : `The maintenance budget for item ${i} is fixed.`;
      const row = turn(i + 1, {
        state: "complete",
        outcome: {
          delivered: [
            {
              id,
              category: "risky_commitment",
              targetUserId: "ada",
              claimIndex: 0,
            },
          ],
        },
      });
      row.utterance.text = text;
      return row;
    });
    const edit = turn(1501);
    edit.utterance.text = specific
      ? "Correction: Friday delivery for Atlas is an estimate, not a guarantee."
      : "Correction: Friday delivery is an estimate.";
    rows.push(edit);
    const analyze: LiveAnalyzer["analyze"] = (ctx) =>
      Promise.resolve({
        ...empty,
        corrections: ctx.correctionCandidates,
      });
    const first = await resume(rows, analyze);
    expect(first.removed.map((a) => [a.id, a.targetUserId])).toEqual(
      specific ? [["Atlas", "ada"]] : []
    );
    expect(first.alerts).toHaveLength(0);
    expect(edit.checkpoint.state).toBe("recovered");
    expect(edit.checkpoint.outcome?.corrections ?? []).toEqual(
      specific ? [{ utteranceId: "live-test:1", claimIndex: 0 }] : []
    );
    const second = await resume(rows, analyze);
    expect(second.removed).toHaveLength(0);
    expect(second.alerts).toHaveLength(0);
    expect(second.contexts).toHaveLength(0);
    expect(rows[1]?.checkpoint.outcome?.delivered?.[0]).toMatchObject({
      id: "Sol",
      targetUserId: "ada",
    });
  }
});

test("three deferred decisions and a correction recover one live critical and one private review finding exactly once", async () => {
  const rows = [
    "We guarantee Friday delivery for Atlas.",
    "We will waive all charges for Sol.",
    "We guarantee delivery of the Harbor project.",
    "Correction: Friday delivery for Atlas is an estimate, not a guarantee.",
  ].map((text, i) => {
    const row = turn(10 * i + 1, { reason: "timeout" });
    row.utterance.text = text;
    return row;
  });
  const analyze: LiveAnalyzer["analyze"] = (ctx) => {
    if (ctx.utterance.startsWith("Correction")) {
      return Promise.resolve({
        ...empty,
        corrections: ctx.correctionCandidates,
      });
    }
    const personal = {
      ...risk,
      alertType: "risky_commitment" as const,
      routing: "personal" as const,
      targetUserId: "ada",
      severity: "high" as const,
    };
    return Promise.resolve({
      ...empty,
      responses: [
        ctx.utterance.includes("Harbor")
          ? personal
          : { ...risk, severity: "critical" },
      ],
    });
  };
  const first = await resume(rows, analyze);
  expect(first.alerts.map((a) => a.triggerUtteranceId)).toEqual([
    "live-test:11",
  ]);
  expect(first.alerts[0]?.recovered).toBe(true);
  expect(first.removed).toHaveLength(0);
  const project = (user: string) =>
    reviewFindings(
      rows.map(({ utterance: t, checkpoint }) => ({
        turnId: t.utteranceId,
        analysis: checkpoint,
        speaker: t.speaker,
        channel: 0,
        offsetSamples: BigInt(t.startOffset * 16_000),
      })),
      user
    );
  expect(project("ada").findings).toHaveLength(1);
  expect(project("ben").findings).toHaveLength(0);
  expect(project("ada").incomplete).toBe(false);
  const again = await resume(rows, analyze);
  expect(again.alerts).toHaveLength(0);
  expect(again.removed).toHaveLength(0);
  expect(project("ada").findings).toHaveLength(1);
});

test("issue metadata round-trips in a restored private receipt without replaying a successful delivery", async () => {
  const delivered = {
    ...receipt,
    category: "self_contradiction" as const,
    targetUserId: "ada",
    issue: { id: "issue_123456781234567812345678", at: 125, claim: 0 },
  };
  const stored = turn(1, {
    state: "complete",
    outcome: { delivered: [delivered] },
  });
  const revisions = new LiveRevisions();
  revisions.restore(stored);
  expect(revisions.snapshot(stored.utterance.utteranceId).delivered).toEqual([
    delivered,
  ]);
  const restarted = await resume([stored], () => Promise.resolve(empty));
  expect(restarted.alerts).toEqual([]);
  expect(restarted.contexts).toEqual([]);
});

test("a repaired library offer survives restart without retiring the hotel warning until the hotel is explicitly corrected", async () => {
  const hotel = turn(1, {
    state: "complete",
    outcome: { delivered: [receipt] },
  });
  hotel.utterance.text = "We can offer a hotel 15%.";
  const library = turn(8);
  library.utterance.text = "We can offer the library 15%. Sorry. I meant 5%.";
  const analyze: LiveAnalyzer["analyze"] = async (ctx) => ({
    ...empty,
    corrections: ctx.correctionCandidates,
  });
  const rows = [hotel, library];
  const before = await resume(rows, analyze);
  expect(before.removed).toHaveLength(0);
  expect(library.checkpoint.outcome?.corrections ?? []).toEqual([]);
  const explicit = turn(17);
  explicit.utterance.text = "Correction. I meant 5% for the hotel.";
  rows.push(explicit);
  const after = await resume(rows, analyze);
  expect(after.removed.map((a) => a.id)).toEqual([receipt.id]);
  expect(explicit.checkpoint.outcome?.corrections).toEqual([
    { utteranceId: hotel.utterance.utteranceId, claimIndex: 0 },
  ]);
  expect((await resume(rows, analyze)).removed).toHaveLength(0);
});

test("an interrupted withdrawal for a different project never replays just because both offers had matching units", async () => {
  const hotel = turn(1, {
    state: "complete",
    outcome: { delivered: [receipt] },
  });
  hotel.utterance.text = "We can offer a hotel 15%.";
  const stale = { utteranceId: hotel.utterance.utteranceId, claimIndex: 0 };
  const library = turn(8, {
    reason: "withdrawal",
    outcome: {
      withdrawalPending: true,
      corrections: [stale],
      withdrawalRoutes: [{ ...receipt, ...stale }],
    },
  });
  library.utterance.text = "We can offer the library 15%. Sorry. I meant 5%.";
  const rows = [hotel, library];
  for (let i = 0; i < 2; i++) {
    const f = await resume(rows, async () => empty);
    expect(f.removed).toEqual([]);
    expect(library.checkpoint.state).toBe("unresolved");
  }
});

test("a disputed speaker with an old account ID cannot resume a pending withdrawal", async () => {
  for (const disputed of [0, 1]) {
    const prior = turn(1, {
      state: "complete",
      outcome: { delivered: [receipt] },
    });
    const ref = { utteranceId: prior.utterance.utteranceId, claimIndex: 0 };
    const edit = turn(8, {
      reason: "withdrawal",
      outcome: {
        withdrawalPending: true,
        corrections: [ref],
        withdrawalRoutes: [{ ...receipt, ...ref }],
      },
    });
    const rows = [prior, edit];
    const { utterance: source } = disputed ? edit : prior;
    source.speaker = { ...source.speaker, nameDisputed: true };
    for (let i = 0; i < 2; i++) {
      const result = await resume(rows, async () => empty);
      expect(result.removed).toEqual([]);
      expect(edit.checkpoint.state).toBe("unresolved");
    }
  }
});

test("a stale receipt cannot redirect a named or ambiguous correction to a second project on restart", async () => {
  for (const [text, expected] of [
    ["Correction, I meant 5% for the library.", []],
    ["Correction, I meant 5%.", []],
    ["Correction, I meant 5% for the hotel.", ["hotel"]],
  ] as const) {
    const hotel = turn(1, {
      state: "complete",
      outcome: { delivered: [{ ...receipt, id: "hotel" }] },
    });
    const library = turn(2, {
      state: "complete",
      outcome: { delivered: [{ ...receipt, id: "library" }] },
    });
    hotel.utterance.text = "Offer the hotel 15%.";
    library.utterance.text = "Offer the library 15%.";
    const ref = { utteranceId: hotel.utterance.utteranceId, claimIndex: 0 };
    const edit = turn(8, {
      reason: "withdrawal",
      outcome: {
        withdrawalPending: true,
        corrections: [ref],
        withdrawalRoutes: [{ ...receipt, ...ref, id: "hotel" }],
      },
    });
    edit.utterance.text = text;
    const rows = [hotel, library, edit];
    const f = await resume(rows, async () => empty);
    expect(
      f.removed.map((r) => r.id),
      text
    ).toEqual([...expected]);
    if (!expected.length) {
      expect(edit.checkpoint.state).toBe("unresolved");
    }
    expect((await resume(rows, async () => empty)).removed).toEqual([]);
  }
});
