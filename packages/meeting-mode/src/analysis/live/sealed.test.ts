import { expect, test } from "bun:test";
import type { PreloadedContextPayload } from "../../constraint/types";
import type { StoredAnalysis } from "./checkpoints";
import { LiveDecisionAnalyzer } from "./live-decision";
import { permitsCommitmentRecovery, settleAnalysis } from "./sealed";

function entry(
  n: number,
  text: string,
  state: StoredAnalysis["checkpoint"]["state"] = "pending"
): StoredAnalysis {
  return {
    utterance: {
      sessionId: "s",
      utteranceId: `t${n}`,
      timestamp: n * 1000,
      channel: 0,
      duration: 1,
      startOffset: n,
      mergedCount: 1,
      confidenceScore: 1,
      wordCount: 8,
      text,
      speaker: {
        speakerId: "s-0",
        type: "TEAM",
        confidence: 1,
        userId: "ada",
        isCurrentUser: true,
        name: "Ada",
        diarizationIndices: [0],
      },
    },
    checkpoint: { state, version: 1, attempt: state === "pending" ? 0 : 1 },
  };
}
const scope = { orgId: "o", clientId: "c", meetingId: "m", sessionId: "s" };
const payload: PreloadedContextPayload = {
  ...scope,
  version: 1,
  loadedAt: 0,
  activePolicyGuardrails: [],
  calendarAgendaItems: [],
  clientNameList: [],
  keywordBlocklists: [],
  knownConstraints: [],
  openDecisions: [],
  priorCommitments: [],
};
const options = {
  scope,
  payload,
  signal: new AbortController().signal,
  save: () => Promise.resolve(true),
};
const guarantee = "I guarantee the Atlas system will always be online.";
const replacement = "Correction, the Atlas guarantee is an estimate only.";
const risky = {
  claim: 0,
  kind: "risky_commitment",
  severity: "critical",
  confidence: 1,
  ref: 0,
};
function analyzer(answers: unknown[], prompts: string[] = []) {
  return new LiveDecisionAnalyzer({
    provider: "meta",
    grouped: true,
    invoke: (prompt) => {
      prompts.push(prompt);
      return Promise.resolve({
        text: JSON.stringify(answers.shift()),
        promptTokens: 12,
        completionTokens: 8,
      });
    },
  });
}
test("meeting closure recovers private findings without any socket, respects old corrections and replays idempotently", async () => {
  const first = entry(1, guarantee);
  const last = entry(80, replacement, "deferred");
  const rows = [
    first,
    ...Array.from({ length: 70 }, (_, i) =>
      entry(i + 2, "An unrelated agenda item.", "complete")
    ),
    last,
  ];
  const prompts: string[] = [];
  const result = await settleAnalysis({
    ...options,
    rows,
    analyzer: analyzer(
      [
        { risks: [risky] },
        { risks: [], corrects: [{ target: 0, confidence: 1 }] },
      ],
      prompts
    ),
  });
  expect(result.recovered).toBe(2);
  expect(result.promptTokens).toBe(24);
  expect(first.checkpoint.outcome?.findings?.[0]?.targetUserId).toBe("ada");
  expect(prompts[0]).not.toContain(replacement);
  expect(prompts[1]).toContain(guarantee);
  expect(last.checkpoint.outcome?.corrections).toEqual([
    { utteranceId: "t1", claimIndex: 0 },
  ]);
  expect(result.revisions).toMatchObject([
    { utteranceId: "t1", remaining: "", replacementId: "t80" },
  ]);
  const retry = await settleAnalysis({
    ...options,
    rows,
    analyzer: analyzer([], prompts),
  });
  expect(retry.revisions).toEqual(result.revisions);
  expect(retry.recovered).toBe(0);
  expect(prompts).toHaveLength(2);
});

test("missing or cross-client context, lost ownership, cancellation and provider failures cannot authorize new results", async () => {
  const prompts: string[] = [];
  const source = entry(1, guarantee);
  const input = {
    ...options,
    rows: [source],
    analyzer: analyzer([{ risks: [risky] }], prompts),
  };
  expect((await settleAnalysis({ ...input, payload: null })).pending).toBe(1);
  expect(
    (
      await settleAnalysis({
        ...input,
        payload: { ...payload, clientId: "other" },
      })
    ).pending
  ).toBe(1);
  expect(
    (await settleAnalysis({ ...input, signal: AbortSignal.abort() })).pending
  ).toBe(1);
  expect(prompts.length).toBe(0);
  await expect(
    settleAnalysis({ ...input, save: () => Promise.resolve(false) })
  ).rejects.toThrow("ownership");
  expect(source.checkpoint.state).toBe("pending");
  await settleAnalysis({ ...input, analyzer: analyzer([{ risks: "broken" }]) });
  expect(source.checkpoint.state).toBe("unresolved");
  expect(source.checkpoint.outcome?.findings).toBeUndefined();
});

test("one review-only attempt after the live retry limit, never retries a sealed failure or a budget decision", async () => {
  const blocked = entry(1, guarantee, "unresolved");
  blocked.checkpoint.reason = "cost_gate";
  const exhausted = entry(2, guarantee, "unresolved");
  exhausted.checkpoint.reason = "retry_limit";
  exhausted.checkpoint.attempt = 3;
  const failed = entry(3, "More work.", "unresolved");
  failed.checkpoint.reason = "retry_limit";
  failed.checkpoint.attempt = 3;
  const prompts: string[] = [];
  const input = {
    ...options,
    rows: [blocked, exhausted, failed],
    analyzer: analyzer([{ risks: [risky] }, { risks: "invalid" }], prompts),
  };
  expect(await settleAnalysis({ ...input, payload: null })).toMatchObject({
    pending: 0,
    unresolved: 3,
  });
  expect(await settleAnalysis(input)).toMatchObject({
    recovered: 1,
    pending: 0,
    unresolved: 2,
  });
  expect(exhausted.checkpoint).toMatchObject({
    state: "recovered",
    attempt: 4,
  });
  expect(exhausted.checkpoint.outcome?.findings?.[0]?.targetUserId).toBe("ada");
  expect(failed.checkpoint).toMatchObject({
    state: "unresolved",
    reason: "sealed_incomplete",
    attempt: 4,
  });
  expect((await settleAnalysis(input)).recovered).toBe(0);
  expect(prompts).toHaveLength(2);
});

test("after closure an undelivered withdrawal stays visible instead of being certified by a new model response", async () => {
  const original = entry(0, guarantee, "complete");
  const correction = entry(10, replacement, "deferred");
  correction.checkpoint.reason = "withdrawal";
  correction.checkpoint.outcome = {
    withdrawalPending: true,
    corrections: [{ utteranceId: "t0", claimIndex: 0 }],
  };
  const prompts: string[] = [];
  const result = await settleAnalysis({
    ...options,
    rows: [original, correction],
    analyzer: analyzer([{ risks: [], corrects: [] }], prompts),
  });
  expect(prompts).toHaveLength(0);
  expect(result.unresolved).toBe(1);
  expect(result.revisions).toHaveLength(1);
  expect(correction.checkpoint.outcome?.withdrawalPending).toBe(true);
});

test("sealed review cannot clear or broaden an unconfirmed private route", async () => {
  for (const answers of [
    { risks: [] },
    { risks: [{ ...risky, kind: "information_risk" }] },
  ]) {
    const first = entry(1, guarantee, "unresolved");
    first.checkpoint.reason = "retry_limit";
    first.checkpoint.attempt = 3;
    first.checkpoint.outcome = {
      undelivered: [
        {
          id: "private",
          claimIndex: 0,
          category: "risky_commitment",
          targetUserId: "ada",
        },
      ],
    };
    const result = await settleAnalysis({
      ...options,
      rows: [first],
      analyzer: analyzer([answers]),
    });
    expect(result.unresolved).toBe(1);
    expect(first.checkpoint.outcome?.findings ?? []).toEqual([]);
    expect(first.checkpoint.state).toBe("unresolved");
  }
});

test("interruption spends the one sealed attempt even if the worker dies before writing its answer", async () => {
  for (const state of ["pending", "deferred", "unresolved"] as const) {
    const original = entry(1, guarantee, state);
    if (state !== "pending") {
      original.checkpoint.attempt = 3;
      original.checkpoint.reason =
        state === "deferred" ? "recovering" : "retry_limit";
    }
    const stored = structuredClone(original);
    let calls = 0;
    for (let i = 0; i < 3; i++) {
      const worker = new AbortController();
      await settleAnalysis({
        ...options,
        rows: [structuredClone(stored)],
        signal: worker.signal,
        save: (_turn, cp) => {
          stored.checkpoint = structuredClone(cp);
          return Promise.resolve(true);
        },
        analyzer: {
          analyze: () => {
            calls++;
            worker.abort();
            return Promise.resolve({
              classification: null,
              response: null,
              promptTokens: 1,
              completionTokens: 1,
            });
          },
        },
      });
    }
    expect(calls).toBe(1);
    expect(stored.checkpoint).toMatchObject({
      state: "unresolved",
      attempt: state === "pending" ? 2 : 4,
      reason: "sealed_interrupted",
    });
  }
});

test("a worker that loses its reservation cannot call the provider", async () => {
  const prompts: string[] = [];
  const source = entry(1, guarantee);
  await expect(
    settleAnalysis({
      ...options,
      rows: [source],
      analyzer: analyzer([{ risks: [risky] }], prompts),
      save: () => Promise.resolve(false),
    })
  ).rejects.toThrow("ownership");
  expect(prompts).toHaveLength(0);
  expect(source.checkpoint.state).toBe("pending");
});

test("a pending sealed turn and an interrupted live claim finish against their own reserved attempts", async () => {
  const source = entry(1, guarantee);
  const other = entry(2, "This is a separate guarantee.", "deferred");
  other.checkpoint.reason = "recovering";
  other.checkpoint.attempt = 2;
  const rows = [source, other];
  const events: unknown[] = [];
  await settleAnalysis({
    ...options,
    rows,
    analyzer: analyzer([{ risks: [risky] }, { risks: [] }]),
    save: (t, cp) => {
      events.push([t.utteranceId, cp.state, cp.attempt]);
      return Promise.resolve(true);
    },
  });
  expect(events).toEqual([
    ["t1", "unresolved", 2],
    ["t1", "recovered", 2],
    ["t2", "unresolved", 3],
    ["t2", "recovered", 3],
  ]);
  expect(source.checkpoint.outcome?.findings?.[0]?.targetUserId).toBe("ada");
});

test("only unflagged settled evidence can become a new shared commitment", () => {
  const verified = entry(1, "We will deliver next week.", "complete");
  expect(permitsCommitmentRecovery(verified)).toBe(true);
  for (const state of [
    "filtered",
    "pending",
    "deferred",
    "unresolved",
  ] as const) {
    expect(permitsCommitmentRecovery(entry(2, "Private", state))).toBe(false);
  }
  const receipt = {
    category: "risky_commitment" as const,
    claimIndex: 0,
    id: "private",
    targetUserId: "ada",
  };
  for (const outcome of [
    { delivered: [receipt] },
    { undelivered: [receipt] },
    { findings: [{ ...receipt, description: "private" }] },
    { withdrawalPending: true },
    { withdrawalRoutes: [{ ...receipt, utteranceId: "earlier" }] },
    { corrections: [{ utteranceId: "earlier", claimIndex: 0 }] },
  ]) {
    expect(
      permitsCommitmentRecovery({
        ...verified,
        checkpoint: { ...verified.checkpoint, outcome },
      })
    ).toBe(false);
  }
  const recovered = entry(3, "We will call.", "recovered");
  expect(permitsCommitmentRecovery(recovered)).toBe(true);
  recovered.checkpoint.signals = {
    s: {
      key: "private",
      category: "tone_warning",
      targetUserId: "ada",
      delivered: true,
    },
  };
  expect(permitsCommitmentRecovery(recovered)).toBe(false);
});

const datesPolicy: PreloadedContextPayload = {
  ...payload,
  activePolicyGuardrails: [
    {
      id: "dates",
      name: "Delivery terms",
      clientId: null,
      severity: "BLOCK",
      ruleType: "CUSTOM",
      description: "Firm delivery dates require prior approval.",
      pattern: null,
      keywords: [],
    },
  ],
};

test("sealed review cannot attach a shared finding to a previously private guardrail", async () => {
  const row = entry(1, "We will deliver the deployment by Friday.");
  const input = { ...options, rows: [row], payload: datesPolicy };
  await settleAnalysis({
    ...input,
    analyzer: analyzer([{ risks: [{ ...risky, ref: 1 }] }]),
  });
  const prior = row.checkpoint.outcome?.findings?.[0];
  expect(prior?.targetUserId).toBe("ada");
  if (!prior) {
    throw new Error("Missing private finding");
  }
  for (const outcome of [{ delivered: [prior] }, { findings: [prior] }]) {
    row.checkpoint = { version: 1, attempt: 1, state: "deferred", outcome };
    await settleAnalysis({
      ...input,
      analyzer: analyzer([
        { risks: [{ ...risky, kind: "policy_violation", ref: 1 }] },
      ]),
    });
    expect(row.checkpoint.outcome?.findings ?? []).toEqual(
      outcome.findings ?? []
    );
  }
});

test("sealed cross-turn corrections cannot broaden the same rule at a different claim and reference", async () => {
  const original = entry(1, "We will deliver the deployment by Friday.");
  await settleAnalysis({
    ...options,
    payload: datesPolicy,
    rows: [original],
    analyzer: analyzer([{ risks: [{ ...risky, ref: 1 }] }]),
  });
  const prior = original.checkpoint.outcome?.findings?.[0];
  if (prior?.targetUserId !== "ada") {
    throw new Error("Missing private finding");
  }
  for (const outcome of [{ delivered: [prior] }, { findings: [prior] }]) {
    original.checkpoint.outcome = outcome;
    const edit = entry(
      8,
      "Correction, we will deliver the deployment by Monday. I shared a password."
    );
    const result = await settleAnalysis({
      ...options,
      payload: datesPolicy,
      rows: [original, edit],
      analyzer: analyzer([
        {
          risks: [
            { ...risky, kind: "policy_violation", claim: 1, ref: 2 },
            { ...risky, kind: "information_risk", claim: 2 },
          ],
          corrects: [{ target: 0, confidence: 1 }],
        },
      ]),
    });
    expect(result.revisions).toEqual([]);
    expect(result.unresolved).toBe(1);
    expect(edit.checkpoint.outcome?.corrections).toBeUndefined();
    expect(edit.checkpoint.outcome?.findings?.map((f) => f.category)).toEqual([
      "information_risk",
    ]);
  }
});

test("a withheld replacement cannot retire the prior claim during sealed review", async () => {
  const original = entry(1, "We offer Atlas an 18% discount.", "complete");
  const edit = entry(8, "Correction, offer Atlas a 17% discount.", "deferred");
  const prior = {
    id: "old",
    category: "risky_commitment" as const,
    targetUserId: "ada",
    claimIndex: 0,
  };
  original.checkpoint.outcome = { delivered: [prior] };
  edit.checkpoint.outcome = {
    findings: [
      {
        ...prior,
        id: "alert_h6hzNob-Y1fDaH3nsNZXwxMV",
        description: "private",
      },
    ],
  };
  const result = await settleAnalysis({
    ...options,
    payload: {
      ...payload,
      activePolicyGuardrails: [
        {
          id: "dates",
          name: "Terms",
          description: "Firm discounts require approval.",
          ruleType: "CUSTOM",
          severity: "BLOCK",
          clientId: null,
          keywords: [],
          pattern: null,
        },
      ],
    },
    rows: [original, edit],
    analyzer: analyzer([
      {
        risks: [{ ...risky, kind: "policy_violation", ref: 2 }],
        corrects: [{ target: 0, confidence: 1 }],
      },
    ]),
  });
  expect(result.revisions).toEqual([]);
  expect(result.unresolved).toBe(1);
  expect(edit.checkpoint.outcome?.corrections).toBeUndefined();
});

test("an omitted failed replacement cannot authorize a sealed correction", async () => {
  const original = entry(1, guarantee, "complete");
  const edit = entry(8, replacement, "deferred");
  const route = {
    id: "old",
    category: "risky_commitment" as const,
    targetUserId: "ada",
    claimIndex: 0,
  };
  original.checkpoint.outcome = { delivered: [route] };
  edit.checkpoint.outcome = {
    undelivered: [{ ...route, id: "never-confirmed" }],
  };
  const result = await settleAnalysis({
    ...options,
    rows: [original, edit],
    analyzer: analyzer([
      { risks: [], corrects: [{ target: 0, confidence: 1 }] },
    ]),
  });
  expect(result.unresolved).toBe(1);
  expect(result.revisions).toEqual([]);
  expect(edit.checkpoint.outcome?.corrections).toBeUndefined();
});

test("sealed review preserves the claim, category and recipient through exhausted live retries", async () => {
  for (const targetUserId of ["ada", "former"]) {
    const row = entry(
      1,
      `${guarantee} I guarantee a Friday delivery.`,
      "unresolved"
    );
    row.checkpoint.reason = "retry_limit";
    row.checkpoint.attempt = 3;
    row.checkpoint.retryClaims = [
      { claimIndex: 0, category: "risky_commitment", targetUserId },
    ];
    const prompts: string[] = [];
    const result = await settleAnalysis({
      ...options,
      rows: [row],
      analyzer: analyzer([{ risks: [risky, { ...risky, claim: 1 }] }], prompts),
    });
    expect(prompts[0]).toContain('"retryClaims":[0]');
    expect(result.recovered).toBe(targetUserId === "ada" ? 1 : 0);
    expect(
      row.checkpoint.outcome?.findings?.map((f) => f.claimIndex) ?? []
    ).toEqual(targetUserId === "ada" ? [0] : []);
  }
});
test("a missing retry clause cannot be cleared by a silent sealed review", async () => {
  const row = entry(1, guarantee, "deferred");
  row.checkpoint.retryClaims = [
    { claimIndex: 8, category: "risky_commitment", targetUserId: "ada" },
  ];
  const prompts: string[] = [];
  const result = await settleAnalysis({
    ...options,
    rows: [row],
    analyzer: analyzer([{ risks: [] }], prompts),
  });
  expect(result.unresolved).toBe(1);
  expect(prompts).toHaveLength(0);
});

test("sealed review cannot reuse a clause index after a wording change", async () => {
  const row = { ...entry(1, guarantee, "deferred"), sourceTextChanged: true };
  row.checkpoint.retryClaims = [
    { claimIndex: 0, category: "risky_commitment", targetUserId: "ada" },
  ];
  const prompts: string[] = [];
  await settleAnalysis({
    ...options,
    rows: [row],
    analyzer: analyzer([{ risks: [risky] }], prompts),
  });
  expect(prompts).toHaveLength(0);
  expect(row.checkpoint.state).toBe("unresolved");
});

test("a provider refusal cannot spend the only sealed attempt of subsequent turns during cooldown", async () => {
  const first = entry(1, "We discussed the agenda.");
  const next = entry(2, guarantee, "deferred");
  const rows = [first, next];
  let calls = 0;
  const model = new LiveDecisionAnalyzer({
    grouped: true,
    provider: "meta",
    invoke: () => {
      calls++;
      if (calls === 1) {
        return Promise.reject(
          Object.assign(new Error("busy"), {
            status: 429,
            headers: new Headers({ "retry-after-ms": "100" }),
          })
        );
      }
      return Promise.resolve({
        text: JSON.stringify({ risks: [risky] }),
        promptTokens: 11,
        completionTokens: 7,
      });
    },
  });
  const reservations: number[] = [];
  const input = {
    ...options,
    rows,
    analyzer: model,
    save: () => {
      reservations.push(model.cooldownMs());
      return Promise.resolve(true);
    },
  };
  const result = await settleAnalysis(input);
  expect(calls).toBe(2);
  expect(reservations).toEqual([0, expect.any(Number), 0, 0]);
  expect(first.checkpoint.reason).toBe("sealed_incomplete");
  expect(next.checkpoint.outcome?.findings?.[0]?.targetUserId).toBe("ada");
  expect(result).toMatchObject({
    recovered: 1,
    pending: 0,
    unresolved: 1,
    promptTokens: 11,
    completionTokens: 7,
  });
  await settleAnalysis(input);
  expect(calls).toBe(2);
});

test("sealed cancellation during cooldown preserves unclaimed jobs and retry scope", async () => {
  const pending = entry(1, guarantee, "deferred");
  pending.checkpoint.retryClaims = [
    { claimIndex: 0, category: "risky_commitment", targetUserId: "ada" },
  ];
  const original = structuredClone(pending.checkpoint);
  const controller = new AbortController();
  const model = analyzer([{ risks: [risky] }]);
  model.cooldownMs = () => 60_000;
  const timer = setTimeout(() => controller.abort(), 20);
  let saves = 0;
  try {
    const result = await settleAnalysis({
      ...options,
      signal: controller.signal,
      rows: [pending],
      analyzer: model,
      save: () => {
        saves++;
        return Promise.resolve(true);
      },
    });
    expect(saves).toBe(0);
    expect(result.pending).toBe(1);
    expect(pending.checkpoint).toEqual(original);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}, 1000);

test("a pause beyond the sealed budget leaves provider jobs intact and still settles local failures", async () => {
  const pending = entry(1, guarantee, "deferred");
  const invalid = entry(2, guarantee, "deferred");
  invalid.checkpoint.retryClaims = [
    { claimIndex: 3, category: "risky_commitment", targetUserId: "ada" },
  ];
  const withdrawal = entry(3, replacement, "deferred");
  withdrawal.checkpoint.outcome = { withdrawalPending: true };
  const model = analyzer([]);
  const until = performance.now() + 100;
  model.cooldownMs = () => Math.max(0, until - performance.now());
  const original = structuredClone(pending.checkpoint);
  const result = await settleAnalysis({
    ...options,
    deadline: performance.now() + 1050,
    rows: [pending, invalid, withdrawal],
    analyzer: model,
  });
  expect(pending.checkpoint).toEqual(original);
  expect(invalid.checkpoint.reason).toBe("sealed_incomplete");
  expect(withdrawal.checkpoint.reason).toBe("closed_withdrawal");
  expect(result).toMatchObject({ recovered: 0, pending: 1, unresolved: 2 });
});

test("a review cancelled between the readiness check and reservation leaves no interruption marker", async () => {
  const controller = new AbortController();
  const row = entry(1, guarantee);
  const result = settleAnalysis({
    ...options,
    rows: [row],
    analyzer: analyzer([]),
    signal: controller.signal,
  });
  controller.abort();
  expect((await result).pending).toBe(1);
  expect(row.checkpoint.state).toBe("pending");
});

test("sealed review includes relevant prior commitments outside recent speech", async () => {
  const original = "Atlas support excludes weekend maintenance.";
  const pending = entry(51, "Atlas support includes weekend maintenance.");
  const prompts: string[] = [];
  await settleAnalysis({
    ...options,
    payload: {
      ...payload,
      priorCommitments: [
        { id: "prior-support", content: original, createdAt: 0 },
      ],
    },
    rows: [
      entry(1, original, "complete"),
      ...Array.from({ length: 49 }, (_, i) =>
        entry(i + 2, "An unrelated agenda item.", "complete")
      ),
      pending,
    ],
    analyzer: analyzer([{ risks: [] }], prompts),
  });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain(original);
});

test("sealed review uses earlier spoken constraints and excludes later ones", async () => {
  const prior = "We cannot ship before Monday.";
  const future = "We cannot share the draft before Friday.";
  const prompts: string[] = [];
  await settleAnalysis({
    ...options,
    rows: [
      entry(1, prior, "complete"),
      ...Array.from({ length: 49 }, (_, i) =>
        entry(i + 2, "An unrelated agenda item.", "complete")
      ),
      entry(51, "We will ship the draft."),
      entry(52, future, "complete"),
    ],
    analyzer: analyzer([{ risks: [] }], prompts),
  });
  expect(prompts[0]).toContain(prior);
  expect(prompts[0]).not.toContain(future);
});

test("sealed review uses stable commitments from the canonical transcript beyond the recent window", async () => {
  const original = "Atlas support excludes weekend maintenance.";
  const later = "Atlas support now includes holiday maintenance.";
  const rows = [
    entry(1, original, "complete"),
    ...Array.from({ length: 49 }, (_, i) =>
      entry(i + 2, "An unrelated agenda item.", "complete")
    ),
    entry(51, "Atlas support includes weekend maintenance."),
    entry(52, later, "complete"),
  ];
  const prompts: string[] = [];
  await settleAnalysis({
    ...options,
    rows,
    commitmentUtteranceIds: new Set(["t1", "t52"]),
    analyzer: analyzer([{ risks: [] }], prompts),
  });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain(original);
  expect(prompts[0]).not.toContain(later);
});
