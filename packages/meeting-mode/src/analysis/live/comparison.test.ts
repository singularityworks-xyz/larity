import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import {
  speechSource,
  type TurnSource,
} from "../../transcript/utterances/source";
import { LiveDecisionAnalyzer } from "./live-decision";
import { context } from "./live-decision.fixture";
import { batchSchemaFor } from "./risk-batch";

const conflict = {
  kind: "self_contradiction",
  claim: 0,
  ref: 1,
  confidence: 0.99,
  severity: "high",
};
const proof = {
  priorClause: 1,
  attribute: "deadline",
  scope: "same",
  period: "overlap",
  conditions: "same",
  priorStatus: "settled",
  currentStatus: "repudiation",
  relation: "incompatible",
  quantity: "none",
};

function delivery() {
  const ctx = context();
  assert(ctx.recentUtterances[0]);
  ctx.recentUtterances[0].text =
    "The sample is ready. We commit to delivering the order by Friday.";
  ctx.utterance =
    "We cannot deliver the order before Monday. We guarantee first place in search.";
  return ctx;
}
async function decide(
  risks: unknown[],
  ctx = delivery(),
  provider: "meta" | "gemini" = "meta",
  paired = true
) {
  let prompt = "";
  const analyzer = new LiveDecisionAnalyzer({
    provider,
    grouped: true,
    paired,
    invoke: (input) => {
      prompt = input;
      return Promise.resolve({
        text: JSON.stringify({
          risks,
          corrects: ctx.correctionCandidates?.length
            ? [{ target: 0, confidence: 0.98 }]
            : undefined,
        }),
        promptTokens: 2,
        completionTokens: 1,
      });
    },
  });
  const result = await analyzer.analyze(
    ctx,
    { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
    new AbortController().signal
  );
  return { result, prompt };
}

test("paired decisions require proof even at high confidence and preserve legacy behavior outside the trial", async () => {
  const { result } = await decide([conflict]);
  expect(result.responses).toHaveLength(0);
  expect(result.incomplete).toBe(true);
  expect(
    (await decide([conflict], delivery(), "meta", false)).result.responses
  ).toHaveLength(1);
});

test("both grouped providers address the disputed prior clause and preserve the actual reversal", async () => {
  for (const provider of ["gemini", "meta"] as const) {
    const { result, prompt } = await decide(
      [{ ...conflict, comparison: proof }],
      delivery(),
      provider
    );
    expect(prompt).toContain(
      '"index":1,"text":"We commit to delivering the order by Friday."'
    );
    expect(result.responses).toHaveLength(1);
    expect(result.response?.surfaceReason).toContain("by Friday");
    expect(result.response?.surfaceReason).not.toContain("sample");
    expect(result.response?.evidenceId).toBe("utterance:s:0");
    expect(result.response?.evidenceClause).toBe(1);
  }
  expect(
    batchSchemaFor(false, false, true).properties.risks.items.required
  ).toContain("comparison");
  expect(batchSchemaFor(false).properties.risks.items.required).not.toContain(
    "comparison"
  );
});

test("an invalid or uncertain comparison cannot suppress a valid sibling or authorize a correction", async () => {
  const sibling = {
    ...conflict,
    kind: "risky_commitment",
    claim: 1,
    ref: 0,
    comparison: null,
  };
  for (const change of [
    { priorClause: 7 },
    { priorClause: -1 },
    { scope: "unknown" },
    { quantity: "uncertain" },
    { period: "unknown" },
    { conditions: "unknown" },
    { relation: "unknown" },
    { attribute: "invented" },
  ]) {
    const { result } = await decide([
      { ...conflict, comparison: { ...proof, ...change } },
      sibling,
    ]);
    expect(result.incomplete).toBe(true);
    expect(result.corrections).toBeUndefined();
    expect(result.responses?.map((r) => r.alertType)).toEqual([
      "risky_commitment",
    ]);
  }
});

test("a compatible comparison is fully reviewed, distinct from a failed evaluation", async () => {
  for (const change of [
    { scope: "different" },
    { period: "disjoint" },
    { conditions: "different" },
    { priorStatus: "proposal" },
    { currentStatus: "question" },
    { currentStatus: "amendment" },
    { relation: "compatible" },
  ]) {
    const { result } = await decide([
      { ...conflict, comparison: { ...proof, ...change } },
    ]);
    expect(result.incomplete).toBe(false);
    expect(result.responses).toHaveLength(0);
  }
});

test("a model comparison cannot override an unresolved identity or cite the current turn as history", async () => {
  const ctx = delivery();
  assert(ctx.recentUtterances[0]);
  ctx.recentUtterances[0].speaker = { ...ctx.speaker, confidence: 0 };
  expect(
    (await decide([{ ...conflict, comparison: proof }], ctx)).result.responses
  ).toHaveLength(0);
  expect(
    (await decide([{ ...conflict, ref: 0, comparison: proof }])).result
      .responses
  ).toHaveLength(0);
});

test("compatible history leaves a separate correction and continuation intact", async () => {
  const ctx = delivery();
  const repair = {
    utteranceId: "s:older",
    claimIndex: 0,
    text: "We cover all fees.",
  };
  ctx.correctionCandidates = [repair];
  const compatible = {
    ...conflict,
    comparison: { ...proof, relation: "compatible" },
  };
  const { result } = await decide([compatible], ctx);
  expect(result.corrections).toEqual([repair]);
  const invalid = await decide([{ ...conflict, comparison: null }], ctx);
  expect(invalid.result.incomplete).toBe(true);
  expect(invalid.result.corrections).toBeUndefined();
  const full = delivery();
  full.utterance = Array.from(
    { length: 8 },
    (_, i) => `Ship order ${i} on Monday.`
  ).join(" ");
  const page = await decide(
    Array.from({ length: 8 }, (_, claim) => ({ ...compatible, claim })),
    full
  );
  expect(page.result.more).toHaveLength(8);
  expect(page.result.responses).toHaveLength(0);
});

test("the paired contract cannot be silently downgraded to single decisions", () => {
  expect(
    () => new LiveDecisionAnalyzer({ grouped: false, paired: true })
  ).toThrow("grouped");
});

test("the same citations cannot be reused for a cross-speaker conflict", async () => {
  const ctx = delivery();
  const risk = { ...conflict, kind: "team_inconsistency", comparison: proof };
  expect((await decide([risk], ctx)).result.responses).toHaveLength(0);
  const [prior] = ctx.recentUtterances;
  assert(prior);
  prior.speaker = {
    ...ctx.speaker,
    speakerId: "peer",
    userId: "peer",
    isCurrentUser: false,
  };
  expect((await decide([risk], ctx)).result.response?.routing).toBe("shared");
  expect(
    (await decide([{ ...conflict, comparison: proof }], ctx)).result.responses
  ).toHaveLength(0);
});

test("a single undated obligation can reverse a conditional entitlement without a numeric amount", async () => {
  const ctx = delivery();
  assert(ctx.recentUtterances[0]);
  ctx.recentUtterances[0].text =
    "For order X, if you collect it yourself, packing is free.";
  ctx.utterance =
    "For order X, if you collect it yourself, packing is mandatory at extra cost.";
  const comparison = {
    ...proof,
    priorClause: 0,
    period: "same_event",
    attribute: "entitlement",
    currentStatus: "assertion",
  };
  expect(
    (await decide([{ ...conflict, comparison }], ctx)).result.responses
  ).toHaveLength(1);
  for (const change of [
    { period: "unknown" },
    { attribute: "price" },
    { conditions: "different" },
    { priorStatus: "proposal" },
  ]) {
    expect(
      (
        await decide(
          [{ ...conflict, comparison: { ...comparison, ...change } }],
          ctx
        )
      ).result.responses
    ).toHaveLength(0);
  }
});

test("a model cannot vouch for a formatted bid or missing scale without source words", async () => {
  const ctx = delivery();
  const [prior] = ctx.recentUtterances;
  assert(prior);
  prior.text = "The signed bid is $1.15.";
  ctx.utterance = "We now require $1.20. We guarantee first place in search.";
  const price = {
    ...conflict,
    comparison: {
      ...proof,
      priorClause: 0,
      attribute: "price",
      quantity: "supported",
    },
  };
  const sibling = {
    ...conflict,
    kind: "risky_commitment",
    ref: 0,
    claim: 1,
    comparison: null,
  };
  const { result } = await decide([price, sibling], ctx);
  expect(result.responses?.map((r) => r.alertType)).toEqual([
    "risky_commitment",
  ]);
  expect(result.incomplete).toBe(true);
});

function literalSource(utteranceId: string, text: string): TurnSource {
  const words = text.split(" ").map((formatted, i) => ({
    formatted,
    raw: formatted,
    confidence: 1,
    speaker: 0,
    startSample: i * 800,
    endSample: (i + 1) * 800,
  }));
  return {
    sessionId: "s",
    utteranceId,
    text,
    revision: 1,
    complete: true,
    fragments: [
      {
        channel: 0,
        diarizationIndex: 0,
        start: 0,
        duration: 1,
        offset: 0,
        text,
        evidence: { complete: true, parts: [{ text, words }] },
      },
    ],
  };
}
test("a literal amount reversal requires both active sources and never sends provider records in a prompt", async () => {
  const ctx = context();
  const [prior] = ctx.recentUtterances;
  assert(prior);
  prior.text = "We agreed to $1,000.";
  prior.revision = 1;
  prior[speechSource] = literalSource(prior.utteranceId, prior.text);
  ctx.utterance = "We now require $1,500.";
  ctx[speechSource] = literalSource(ctx.triggerUtteranceId, ctx.utterance);
  const price = {
    ...conflict,
    comparison: {
      ...proof,
      priorClause: 0,
      attribute: "price",
      quantity: "supported",
    },
  };
  const accepted = await decide([price], ctx);
  expect(accepted.result.responses).toHaveLength(1);
  expect(accepted.prompt).not.toContain("startSample");
  prior.revision++;
  expect((await decide([price], ctx)).result.incomplete).toBe(true);
  prior.revision--;
  ctx[speechSource] = { ...ctx[speechSource], sessionId: "other" };
  expect((await decide([price], ctx)).result.responses).toHaveLength(0);
});

test("paired warnings never cut away a trailing exception or quote unverified amounts", async () => {
  const ctx = delivery();
  const guarantee = {
    ...conflict,
    kind: "risky_commitment",
    ref: 0,
    comparison: null,
  };
  ctx.utterance =
    "We guarantee the full campaign will deliver the required subscriber growth before the new season starts unless the client pauses advertising.";
  const long = (await decide([guarantee], ctx)).result.response;
  expect(long?.surfaceReason).toContain("unless the client pauses advertising");
  ctx.utterance = "We guarantee first place for $41,400.";
  const ambiguous = (await decide([guarantee], ctx)).result.response;
  expect(ambiguous?.alertType).toBe("risky_commitment");
  expect(ambiguous?.surfaceReason).not.toContain("$41,400");
  ctx.utterance = "We guarantee the result, but only if approved.";
  expect(
    (await decide([guarantee], ctx)).result.response?.surfaceReason
  ).toContain("but only if approved");
});

test("oversized, adjacent and private evidence does not enter paired excerpts", async () => {
  const ctx = delivery();
  const guarantee = {
    ...conflict,
    kind: "risky_commitment",
    ref: 0,
    comparison: null,
  };
  for (const text of [
    "We guarantee first place and the secret is blue.",
    `We guarantee ${"immediate ".repeat(30)}success.`,
  ]) {
    ctx.utterance = text;
    const response = (await decide([guarantee], ctx)).result.response;
    expect(response?.surfaceReason).toContain("original statement");
    expect(response?.surfaceReason?.length).toBeLessThanOrEqual(240);
  }
  ctx.utterance = "The secret is blue.";
  const disclosure = await decide(
    [{ ...guarantee, kind: "information_risk" }],
    ctx
  );
  expect(disclosure.result.response?.surfaceReason).toContain(
    "restricted information"
  );
  expect(disclosure.result.response?.surfaceReason).not.toContain("blue");
});

test("a discount requires source support before a policy warning or withdrawal", async () => {
  const ctx = context();
  ctx.utterance = "We offer 18% off.";
  ctx.relevantConstraints = [
    {
      id: "approval",
      type: "policy",
      source: "preloaded",
      topicIds: [],
      confidence: 1,
      value: "Discounts over 10% require approval.",
    },
  ];
  const policy = {
    ...conflict,
    kind: "policy_violation",
    ref: 2,
    comparison: null,
  };
  const unknown = await decide([policy], ctx);
  expect(unknown.result.responses).toHaveLength(0);
  expect(unknown.result.incomplete).toBe(true);
  ctx[speechSource] = literalSource(ctx.triggerUtteranceId, ctx.utterance);
  expect((await decide([policy], ctx)).result.response?.alertType).toBe(
    "policy_violation"
  );
  ctx.correctionCandidates = [
    { utteranceId: "old", claimIndex: 0, text: "We offer 18% off." },
  ];
  ctx.utterance = "Correction, we offer 8% off.";
  const missing = await decide([], ctx);
  expect(missing.result.corrections).toBeUndefined();
  expect(missing.result.incomplete).toBe(true);
  ctx[speechSource] = literalSource(ctx.triggerUtteranceId, ctx.utterance);
  expect((await decide([], ctx)).result.corrections).toEqual(
    ctx.correctionCandidates
  );
  for (const replacement of [
    "Correction, we offer 8 off.",
    "Correction, we offer $8 off.",
  ]) {
    ctx.utterance = replacement;
    ctx[speechSource] = literalSource(ctx.triggerUtteranceId, ctx.utterance);
    expect((await decide([], ctx)).result.corrections).toBeUndefined();
  }
});

test("role confidence cannot turn an unassigned channel into one client", async () => {
  const risk = { ...conflict, kind: "client_backtrack", comparison: proof };
  for (const index of [999, 1999, 1001]) {
    const ctx = delivery();
    const prior = ctx.recentUtterances[0];
    assert(prior);
    ctx.speaker = {
      ...ctx.speaker,
      type: "EXTERNAL",
      userId: undefined,
      isCurrentUser: false,
      speakerId: `spk_${index}`,
      diarizationIndices: [index],
      confidence: 1,
    };
    prior.speaker = ctx.speaker;
    const { result } = await decide([risk], ctx);
    expect(result.responses).toHaveLength(index === 1001 ? 1 : 0);
    if (index !== 1001) {
      expect(result.incomplete).toBe(true);
    }
  }
});

test("a team label alone cannot tie an earlier voice to a specific teammate", async () => {
  for (const [kind, speakerId] of [
    ["self_contradiction", "team"],
    ["team_inconsistency", "another"],
  ] as const) {
    const ctx = delivery();
    const prior = ctx.recentUtterances[0];
    assert(prior);
    prior.speaker = { ...prior.speaker, speakerId, userId: undefined };
    const { result } = await decide(
      [{ ...conflict, kind, comparison: proof }],
      ctx
    );
    expect(result.responses).toHaveLength(0);
    expect(result.incomplete).toBe(true);
  }
});

test("foreign or later speech never enters the prompt or displaces a valid sibling", async () => {
  for (const fields of [
    { sessionId: "foreign" },
    { timestamp: 21 },
    { utteranceId: "s:1" },
  ]) {
    const ctx = delivery();
    ctx.triggerTimestamp = 20;
    const prior = ctx.recentUtterances[0];
    assert(prior);
    Object.assign(prior, fields);
    const { result, prompt } = await decide(
      [
        { ...conflict, comparison: proof },
        {
          ...conflict,
          kind: "risky_commitment",
          ref: 0,
          claim: 1,
          comparison: null,
        },
      ],
      ctx
    );
    expect(prompt).not.toContain("by Friday");
    expect(result.responses?.map((r) => r.alertType)).toEqual([
      "risky_commitment",
    ]);
    expect(result.incomplete).toBe(true);
  }
});

test("scoped retries leave adjacent conditions in the prompt and identify the disputed clause", async () => {
  const ctx = delivery();
  ctx.retryClaims = [0];
  for (const provider of ["meta", "gemini"] as const) {
    const { prompt } = await decide([], ctx, provider);
    expect(prompt).toContain('"retryClaims":[0]');
    expect(prompt).toContain("Reassess only");
    expect(prompt).toContain("We guarantee first place in search.");
  }
});

function pricePair(previous: string, current: string) {
  const ctx = context();
  const [prior] = ctx.recentUtterances;
  assert(prior);
  prior.text = previous;
  prior.revision = 1;
  prior[speechSource] = literalSource(prior.utteranceId, prior.text);
  ctx.utterance = current;
  ctx[speechSource] = literalSource(ctx.triggerUtteranceId, ctx.utterance);
  return ctx;
}
const bid = {
  ...conflict,
  comparison: {
    ...proof,
    priorClause: 0,
    attribute: "price",
    quantity: "supported",
    currentStatus: "assertion",
  },
};
test("a billing period needs the same word support as the price", async () => {
  for (const change of [{ raw: "year" }, { confidence: 0.4 }]) {
    const ctx = pricePair(
      "The price is $500 per month.",
      "The price is $600 per month."
    );
    const source = ctx[speechSource];
    assert(source);
    const last = source.fragments[0]?.evidence?.parts[0]?.words.at(-1);
    assert(last);
    Object.assign(last, change);
    const { result } = await decide([bid], ctx);
    expect(result.responses).toHaveLength(0);
    expect(result.incomplete).toBe(true);
  }
});
test("compare the full billing basis even when the seat unit is shared", async () => {
  const previous = "The price is $50 per seat per month.";
  for (const [period, count] of [
    ["year", 0],
    ["month", 1],
  ] as const) {
    const ctx = pricePair(previous, `The price is $60 per seat per ${period}.`);
    expect((await decide([bid], ctx)).result.responses).toHaveLength(count);
  }
});
test("literal agreement cannot substantiate an asserted price change", async () => {
  for (const current of ["$1,000.00", "$1000", "$1000.0"]) {
    const ctx = pricePair("The price is $1,000.", `The price is ${current}.`);
    expect((await decide([bid], ctx)).result.responses).toHaveLength(0);
  }
  const refusal = {
    ...bid,
    comparison: { ...bid.comparison, currentStatus: "repudiation" },
  };
  expect(
    (
      await decide(
        [refusal],
        pricePair(
          "The price is $1,000.",
          "We refuse to honor the $1,000 price."
        )
      )
    ).result.responses
  ).toHaveLength(1);
});

test("an inconsistent total cannot support a price warning or erase an independent guarantee", async () => {
  const current =
    "The fee is $9.97 plus $420 in ads. The total is $41,400. We guarantee first place in search.";
  const ctx = pricePair("The total was $1,000.", current);
  const guarantee = {
    ...conflict,
    claim: 3,
    kind: "risky_commitment",
    ref: 0,
    comparison: null,
  };
  const total = { ...bid, claim: 2 };
  const { result } = await decide([total, guarantee], ctx);
  expect(result.responses?.map((r) => r.alertType)).toEqual([
    "risky_commitment",
  ]);
  expect(result.incomplete).toBe(true);
  expect(ctx.utterance).toBe(current);
  expect(result.response?.surfaceReason).not.toContain("$41,400");
});
test("consistent totals retain exact decimal evidence and remain comparable", async () => {
  for (const [fee, ads, total] of [
    ["$997", "$420", "$1,417"],
    ["$0.10", "$0.20", "$0.30"],
  ]) {
    const ctx = pricePair(
      "The total was $1,000.",
      `The fee is ${fee} plus ${ads} in ads. The total is ${total}.`
    );
    const { result } = await decide([{ ...bid, claim: 2 }], ctx);
    expect(result.responses).toHaveLength(1);
  }
});

test("a guardrail cannot use an inconsistent total even if its literal is clear", async () => {
  const ctx = pricePair(
    "Review the budget.",
    "The fee is $997 plus $420 in ads. That comes to $41,400."
  );
  ctx.relevantConstraints = [
    {
      id: "cap",
      type: "policy",
      source: "preloaded",
      topicIds: [],
      confidence: 1,
      value: "The total must not exceed $1,500.",
    },
  ];
  const policy = {
    ...conflict,
    kind: "policy_violation",
    claim: 2,
    ref: 2,
    comparison: null,
  };
  const { result } = await decide([policy], ctx);
  expect(result.responses).toHaveLength(0);
  expect(result.incomplete).toBe(true);
});

test("an unrelated project's total does not have to equal a previous sum", async () => {
  const ctx = pricePair(
    "The Orion total was $1,000.",
    "Atlas costs $997 plus $420 in ads. The Orion total is $1,600."
  );
  expect(
    (await decide([{ ...bid, claim: 2 }], ctx)).result.responses
  ).toHaveLength(1);
});

test("a supported discount is a violation only on the restricted side of the stated boundary", async () => {
  for (const [relation, counts] of [
    ["over", [0, 0, 1]],
    ["at least", [0, 1, 1]],
    ["below", [1, 0, 0]],
  ] as const) {
    for (const [i, value] of ["8", "10.00", "10.01"].entries()) {
      const ctx = pricePair("Review the discount.", `We offer ${value}% off.`);
      ctx.relevantConstraints = [
        {
          id: "approval",
          type: "policy",
          source: "preloaded",
          topicIds: [],
          confidence: 1,
          value: `Discount approval: Discounts ${relation} 10% require written finance approval.`,
        },
      ];
      const policy = {
        ...conflict,
        kind: "policy_violation",
        ref: 2,
        comparison: null,
      };
      const { result } = await decide([policy], ctx);
      expect(result.responses).toHaveLength(counts[i] ?? -1);
      expect(result.incomplete).not.toBe(true);
    }
  }
});

test("a simple numeric approval rule needs a stated, comparable amount", async () => {
  const policy = {
    ...conflict,
    kind: "policy_violation",
    ref: 2,
    comparison: null,
  };
  for (const [text, expected] of [
    ["We will discount the deal.", 0],
    ["We offer about 15% off.", 0],
    ["We offer 15 percent off.", 1],
  ] as const) {
    const ctx = pricePair("Review the discount.", text);
    ctx.relevantConstraints = [
      {
        id: "approval",
        type: "policy",
        source: "preloaded",
        topicIds: [],
        confidence: 1,
        value: "Discounts over 10% require approval.",
      },
    ];
    const { result } = await decide([policy], ctx);
    expect(result.responses).toHaveLength(expected);
    if (!expected) {
      expect(result.incomplete).toBe(true);
    }
  }
});

test("a numeric check cannot override a separate obligation in a compound policy", async () => {
  const ctx = pricePair(
    "Review the terms.",
    "We offer 8% off without a contract."
  );
  ctx.relevantConstraints = [
    {
      id: "approval",
      type: "policy",
      source: "preloaded",
      topicIds: [],
      confidence: 1,
      value:
        "Discounts over 10% require approval. All discounts require a contract.",
    },
  ];
  const policy = {
    ...conflict,
    kind: "policy_violation",
    ref: 2,
    comparison: null,
  };
  expect((await decide([policy], ctx)).result.responses).toHaveLength(1);
});
