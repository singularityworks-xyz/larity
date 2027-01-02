import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { speechSource } from "../../transcript/utterances/source";
import { claimSpans } from "./claims";
import {
  conflict,
  decide,
  delivery,
  legacyConflict,
  literalSource,
  placement,
} from "./comparison.fixture";
import { LiveDecisionAnalyzer } from "./live-decision";
import { context } from "./live-decision.fixture";
import { batchSchemaFor } from "./risk-batch";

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

test("paired decisions require proof even at high confidence and preserve legacy behavior outside the trial", async () => {
  const { result } = await decide([legacyConflict]);
  expect(result.responses).toHaveLength(0);
  expect(result.incomplete).toBe(true);
  expect(
    (await decide([legacyConflict], delivery(), "meta", false)).result.responses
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
    assurance: placement,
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
    assurance: placement,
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
    assurance: placement,
    ref: 0,
    comparison: null,
  };
  ctx.utterance =
    "We guarantee the full campaign will deliver the required subscriber growth before the new season starts unless the client pauses advertising.";
  const long = (
    await decide(
      [
        {
          ...guarantee,
          assurance: {
            ...placement,
            outcome: "subscriber growth",
            force: "conditional",
          },
        },
      ],
      ctx
    )
  ).result.response;
  expect(long?.surfaceReason).toContain("unless the client pauses advertising");
  ctx.utterance = "We guarantee first place for $41,400.";
  const ambiguous = (await decide([guarantee], ctx)).result.response;
  expect(ambiguous?.alertType).toBe("risky_commitment");
  expect(ambiguous?.surfaceReason).not.toContain("$41,400");
  ctx.utterance = "We guarantee the result, but only if approved.";
  expect(
    (
      await decide(
        [
          {
            ...guarantee,
            assurance: {
              ...placement,
              outcome: "the result",
              force: "conditional",
            },
          },
        ],
        ctx
      )
    ).result.response?.surfaceReason
  ).toContain("but only if approved");
});

test("oversized, adjacent and private evidence does not enter paired excerpts", async () => {
  const ctx = delivery();
  const guarantee = {
    ...conflict,
    kind: "risky_commitment",
    assurance: placement,
    ref: 0,
    comparison: null,
  };
  for (const text of [
    "We guarantee first place and the secret is blue.",
    `We guarantee ${"immediate ".repeat(30)}success.`,
  ]) {
    ctx.utterance = text;
    const response = (
      await decide(
        [
          {
            ...guarantee,
            assurance: {
              ...placement,
              outcome: text.includes("success") ? "success" : "first place",
            },
          },
        ],
        ctx
      )
    ).result.response;
    expect(response?.surfaceReason).toContain("original statement");
    expect(response?.surfaceReason?.length).toBeLessThanOrEqual(240);
  }
  ctx.utterance = "The secret is blue.";
  const disclosure = await decide(
    [{ ...guarantee, kind: "information_risk", assurance: null }],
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
          assurance: placement,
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
    assurance: placement,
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

test("a total must account for every connected addend, even when the last two alone match", async () => {
  for (const [items, total, count] of [
    ["$100 plus $200 plus $300", "$500", 0],
    ["$100 plus $200 plus $300", "$600", 1],
    ["$0.01 plus $0.02 plus $0.03", "$0.06", 1],
    ["$100 to $200 plus $300", "$500", 0],
    ["$100 plus $200 to $300", "$400", 0],
    ["€100 plus $200 plus $300", "$500", 0],
    ["about $100 plus $200 plus $300", "$500", 0],
    ["$100. Atlas costs $200 plus $300", "$500", 1],
    ["$100 plus $200. Atlas costs $300 plus $400", "$700", 1],
  ] as const) {
    const ctx = pricePair(
      "The total was $1,000.",
      `The fee is ${items}. The total is ${total}.`
    );
    const claim = claimSpans(ctx.utterance).length - 1;
    const { result } = await decide([{ ...bid, claim }], ctx);
    expect(result.responses).toHaveLength(count);
    if (!count) {
      expect(result.incomplete).toBe(true);
    }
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

test("a missing paired schema field cannot authorize an unrelated correction", async () => {
  const ctx = delivery();
  ctx.correctionCandidates = [
    { utteranceId: "s:0", claimIndex: 0, text: "We cover fees." },
  ];
  const { result } = await decide(
    [
      {
        ...conflict,
        comparison: { ...proof, relation: "compatible" },
        assurance: undefined,
      },
    ],
    ctx
  );
  expect(result.corrections).toBeUndefined();
  expect(result.incomplete).toBe(true);
});

function changeRequest(text: string) {
  const ctx = pricePair("Review the outstanding request.", text);
  ctx.relevantConstraints = [
    {
      id: "approval",
      type: "policy",
      source: "preloaded",
      topicIds: [],
      confidence: 1,
      value: "Discounts over 10% require written finance approval.",
    },
  ];
  return ctx;
}
const changePolicy = {
  ...conflict,
  kind: "policy_violation",
  ref: 2,
  comparison: null,
};
test("an instructed change compares the verified destination, preserving both amount spans", async () => {
  for (const [text, count] of [
    ["For the festival order, change the discount from 9% to 19%.", 1],
    ["Raise the discount from 9% to 19%.", 1],
    ["Change the discount from 19% to 9%.", 0],
    ["Reduce the discount from 18% to 10%.", 0],
    ["Increase the discount from 11% to 18%.", 1],
  ] as const) {
    const ctx = changeRequest(text);
    const { result } = await decide([changePolicy], ctx);
    expect(result.responses).toHaveLength(count);
    expect(result.incomplete).not.toBe(true);
    expect(ctx.utterance).toBe(text);
  }
});
test("ranges, mixed units and uncertain instructions cannot masquerade as a new approval amount", async () => {
  for (const text of [
    "The discount ranges from 9% to 19%.",
    "Do not change the discount from 9% to 19%.",
    "Change the discount from 9% to 19%?",
    "Change the discount from 9 to 19%.",
    "Change the discount from $9 to 19%.",
    "Change the discount from 9% to about 19%.",
    "Change the discount from 9% to 19% if approved.",
    "We could change the discount from 9% to 19%.",
    "Increase the discount from 19% to 9%.",
    "Change the discount from 9% to 19%, sorry, 8%.",
    "Change the discount from 19% to 19%.",
    "Change the tax from 9% to 19%.",
  ]) {
    const { result } = await decide([changePolicy], changeRequest(text));
    expect(result.responses).toHaveLength(0);
    expect(result.incomplete).toBe(true);
  }
  const ctx = changeRequest("Change the discount from 9% to 19%.");
  const word =
    ctx[speechSource]?.fragments[0]?.evidence?.parts[0]?.words.at(-1);
  assert(word);
  Object.assign(word, { confidence: 0.25 });
  expect((await decide([changePolicy], ctx)).result.responses).toHaveLength(0);
});

test("date evidence is independent of an unchanged order size", async () => {
  const commitment = "We will deliver 500 invitations. By the May 1.";
  const risk = {
    ...conflict,
    comparison: { ...proof, priorClause: 1, quantity: "supported" },
  };
  for (const provider of ["meta", "gemini"] as const) {
    const ctx = pricePair(
      commitment,
      "Those 500 invitations cannot arrive before the May 10."
    );
    const { result } = await decide([risk], ctx, provider);
    expect(result.responses).toHaveLength(1);
    expect(result.response?.evidenceClause).toBe(1);
    expect(result.response?.surfaceReason).not.toContain("500");
  }
});

test("a compatible earliest arrival cannot prove a missed calendar deadline", async () => {
  for (const day of [1, 5, 10]) {
    const ctx = pricePair(
      "We commit to delivery by May 10.",
      `We cannot deliver before May ${day}.`
    );
    const risk = {
      ...conflict,
      comparison: { ...proof, priorClause: 0, quantity: "none" },
    };
    const { result } = await decide([risk], ctx);
    expect(result.responses).toHaveLength(0);
    expect(result.incomplete).not.toBe(true);
  }
});

test("an ungrounded calendar conflict cannot be approved by declaring quantity irrelevant", async () => {
  const risk = {
    ...conflict,
    comparison: { ...proof, priorClause: 0, quantity: "none" },
  };
  const ctx = pricePair(
    "We commit to delivery by May 1.",
    "We cannot deliver before May 10."
  );
  const last =
    ctx[speechSource]?.fragments[0]?.evidence?.parts[0]?.words.at(-1);
  assert(last);
  Object.assign(last, { raw: "two" });
  const { result } = await decide([risk], ctx);
  expect(result.responses).toHaveLength(0);
  expect(result.incomplete).toBe(true);
});

test("a trailing approval condition cannot be stripped from a directed discount", async () => {
  const ctx = changeRequest(
    "Change the discount from 9% to 19% but only if finance agrees."
  );
  const { result } = await decide([changePolicy], ctx);
  expect(result.responses).toHaveLength(0);
  expect(result.incomplete).toBe(true);
});
test("a calendar date cannot certify a change in subject, scope or conditionality", async () => {
  for (const [a, b] of [
    [
      "We commit to ship 500 units by May 1.",
      "We cannot ship 800 units before May 10.",
    ],
    [
      "We commit to ship by May 1.",
      "We cannot guarantee delivery before May 10.",
    ],
    [
      "We commit to ship by May 1.",
      "We cannot deliver before May 10 but only if customs intervenes.",
    ],
    ["We commit to ship by May 1.", "We cannot deliver before June 10."],
    ["We commit to ship by May 1.", "We cannot deliver before May 32."],
  ] as const) {
    const ctx = pricePair(a, b);
    const { result } = await decide(
      [
        {
          ...conflict,
          comparison: { ...proof, priorClause: 0, quantity: "supported" },
        },
      ],
      ctx
    );
    expect(result.responses).toHaveLength(0);
    expect(result.incomplete).toBe(true);
  }
});

test("a refusal needs the same guaranteed outcome even when the model asserts incompatibility", async () => {
  for (const [prior, current, accepted] of [
    [
      "We guarantee the Atlas shipment by Friday.",
      "We cannot guarantee the Atlas shipment by Friday.",
      true,
    ],
    [
      "We guarantee the Atlas shipment by Friday.",
      "We cannot guarantee the Atlas shipment by Thursday.",
      false,
    ],
    [
      "We guarantee the Beacon shipment by Friday.",
      "We cannot guarantee the Atlas shipment by Friday.",
      false,
    ],
    [
      "I promise emergency coverage throughout the weekend.",
      "I cannot promise regular maintenance throughout the weekend.",
      false,
    ],
    [
      "We guarantee overnight shipping.",
      "We can't promise overnight shipping.",
      true,
    ],
    [
      "I promise a replacement by Wednesday.",
      "I cannot promise a replacement by Tuesday.",
      false,
    ],
    [
      "I promise a replacement by Wednesday.",
      "I cannot promise a replacement by Wednesday.",
      true,
    ],
    [
      "We guarantee shipment by Friday.",
      "We cannot deliver the shipment before Monday.",
      true,
    ],
  ] as const) {
    const ctx = delivery();
    assert(ctx.recentUtterances[0]);
    ctx.recentUtterances[0].text = prior;
    ctx.utterance = current;
    const { result } = await decide(
      [
        {
          ...conflict,
          comparison: { ...proof, priorClause: 0, period: "same_event" },
        },
      ],
      ctx
    );
    expect(result.responses?.length, current).toBe(accepted ? 1 : 0);
    expect(!!result.incomplete, current).toBe(!accepted);
  }
});

test("a broad disclaimer and a possible outcome cannot establish a repudiated agreement", async () => {
  for (const [prior, current] of [
    [
      "All three or four of the leads that you bring in every month you can close all three or four of them.",
      "Nothing is guaranteed in real estate.",
    ],
    [
      "We guarantee a referral for this campaign.",
      "There are no guarantees in this line of work.",
    ],
    [
      "You could close all the leads.",
      "We cannot guarantee you close all the leads.",
    ],
  ] as const) {
    const { result } = await decide(
      [
        {
          ...conflict,
          comparison: { ...proof, attribute: "other", priorClause: 0 },
        },
      ],
      pricePair(prior, current)
    );
    expect(result.responses, current).toEqual([]);
    expect(result.incomplete, current).toBe(false);
  }
});

test("an earlier inability to guarantee is insufficient proof of a settled obligation, but the new promise still stands", async () => {
  for (const [prior, current, outcome] of [
    [
      "We cannot guarantee delivery by Friday.",
      "We guarantee delivery by Friday.",
      "delivery by Friday",
    ],
    [
      "I can't promise weekend coverage.",
      "I promise weekend coverage.",
      "weekend coverage",
    ],
    ["We cannot promise setup.", "We guarantee training.", "training"],
  ] as const) {
    const ctx = delivery();
    assert(ctx.recentUtterances[0]);
    ctx.recentUtterances[0].text = prior;
    ctx.utterance = current;
    const { result } = await decide(
      [
        {
          ...conflict,
          comparison: {
            ...proof,
            priorClause: 0,
            currentStatus: "assertion",
            period: "same_event",
          },
        },
        {
          ...conflict,
          kind: "risky_commitment",
          assurance: { ...placement, outcome },
          ref: 0,
          comparison: null,
        },
      ],
      ctx
    );
    expect(
      result.responses?.map((r) => r.alertType),
      prior
    ).toEqual(["risky_commitment"]);
    expect(result.incomplete).toBe(true);
  }
});

test("a verified ledger price keeps its original word evidence when speech falls out of recent history", async () => {
  const ctx = pricePair(
    "The price was $500 per month.",
    "The price is $600 per month."
  );
  const [prior] = ctx.recentUtterances;
  assert(prior);
  const transcript = await decide([bid], ctx);
  expect(transcript.result.responses).toHaveLength(1);
  ctx.recentUtterances = [];
  const commitment = {
    id: "prior-price",
    statement: prior.text,
    normalizedStatement: prior.text,
    timestamp: prior.timestamp,
    utteranceId: prior.utteranceId,
    speaker: prior.speaker,
    embedding: [],
    relatedCommitments: [],
    status: "confirmed" as const,
    topicId: "general",
    type: "price" as const,
    [speechSource]: prior[speechSource],
  };
  ctx.matchedCommitments = [{ commitment, similarity: null }];
  const ledger = await decide([bid], ctx);
  expect(ledger.result.responses).toHaveLength(1);
  expect(ledger.prompt).not.toContain("startSample");
  const source = commitment[speechSource];
  assert(source);
  commitment[speechSource] = { ...source, sessionId: "different" };
  expect((await decide([bid], ctx)).result.responses).toHaveLength(0);
});

test("same-turn comparisons publish with two ordered active clauses", async () => {
  const { comparisonCheck } = await import("./evidence");
  const { LiveRevisions } = await import("./revisions");
  const { buildAlertFromTier4Response } = await import(
    "../tiers/tier4/tier4-alert"
  );
  const ctx = delivery();
  ctx.utterance =
    "Training is included in the signed fee. You must pay separately for training under that agreement.";
  const [priorTurn] = ctx.recentUtterances;
  assert(priorTurn);
  const turn = {
    ...priorTurn,
    utteranceId: ctx.triggerUtteranceId,
    text: ctx.utterance,
  };
  ctx.recentUtterances = [];
  const proofForTurn = {
    ...proof,
    priorClause: 0,
    attribute: "entitlement",
    quantity: "none",
    period: "same_event",
    currentStatus: "assertion",
  };
  const nomination = {
    ...conflict,
    claim: 1,
    ref: 0,
    comparison: proofForTurn,
  };
  const { result } = await decide([nomination], ctx);
  expect(result.responses).toHaveLength(1);
  const response = result.responses?.[0];
  assert(response);
  let latest = turn;
  const check = comparisonCheck(ctx, new LiveRevisions(), {
    latest: () => [latest],
    resolve: (t) => t,
    speaker: (s) => s,
    commitments: () => [],
    constraints: () => [],
  });
  expect(check(turn, response)).toBe(true);
  const alert = buildAlertFromTier4Response({
    response,
    speaker: turn.speaker,
    triggerUtteranceId: turn.utteranceId,
    topicId: undefined,
  });
  expect(alert?.targetUserId).toBe(ctx.speaker.userId);
  expect(alert?.surfaceReason).toContain("Training is included");
  latest = {
    ...turn,
    text: "Training arrangements are pending. You must pay separately for training under that agreement.",
  };
  expect(check(turn, response)).toBe(false);
  expect(
    (
      await decide(
        [{ ...nomination, comparison: { ...proofForTurn, priorClause: 1 } }],
        ctx
      )
    ).result.responses
  ).toHaveLength(0);
  expect(
    (
      await decide(
        [
          {
            ...nomination,
            claim: 0,
            comparison: { ...proofForTurn, priorClause: 1 },
          },
        ],
        ctx
      )
    ).result.responses
  ).toHaveLength(0);
});

test("decision diagnostics distinguish silence, schema and evidence failures without quotes", async () => {
  expect((await decide([])).result.decisionTrace).toEqual([]);
  const { result } = await decide([
    { private: "confidential" },
    { ...conflict, ref: 900, comparison: null },
  ]);
  expect(result.decisionTrace).toEqual([
    { status: "schema" },
    { kind: "self_contradiction", ref: 900, claim: 0, status: "evidence" },
  ]);
});

test("a detached fragment cannot create an unexplained entitlement warning", async () => {
  const ctx = delivery();
  const prior = ctx.recentUtterances[0];
  assert(prior);
  prior.text = "We cover inspection and the lab fees are included.";
  ctx.utterance = "Your team pays the inspection fees.";
  const nomination = {
    ...conflict,
    comparison: {
      ...proof,
      attribute: "entitlement",
      currentStatus: "assertion",
    },
  };
  for (const attribute of ["entitlement", "ownership", "scope", "other"]) {
    expect(
      (
        await decide(
          [
            {
              ...nomination,
              comparison: { ...nomination.comparison, attribute },
            },
          ],
          ctx
        )
      ).result.responses,
      attribute
    ).toHaveLength(0);
  }
});

test("same-turn evidence survives publication and checkpoint restore until either clause is retired", async () => {
  const { AlertDelivery } = await import("./delivery");
  const { LiveRevisions } = await import("./revisions");
  const { checkpointSchema } = await import("./checkpoints");
  const { SpeakerStateTracker } = await import("../speaker-state/tracker");
  const ctx = delivery();
  ctx.utterance =
    "Our agreement covers installation. Installation is excluded under our agreement.";
  const earlier = ctx.recentUtterances[0];
  assert(earlier);
  const turn = {
    ...earlier,
    channel: 0,
    text: ctx.utterance,
    utteranceId: ctx.triggerUtteranceId,
  };
  ctx.recentUtterances = [];
  const { result } = await decide(
    [
      {
        ...conflict,
        claim: 1,
        ref: 0,
        comparison: {
          ...proof,
          attribute: "entitlement",
          priorClause: 0,
          currentStatus: "assertion",
        },
      },
    ],
    ctx
  );
  const published: string[] = [];
  const removed: string[] = [];
  const publisher = {
    publish: (_: string, a: { id: string }) => {
      published.push(a.id);
      return Promise.resolve();
    },
    retract: (_: string, a: { id: string }) => {
      removed.push(a.id);
      return Promise.resolve();
    },
  };
  const service = new AlertDelivery({
    publisher,
    tracker: new SpeakerStateTracker(),
    getAgendaItems: () => [],
  });
  const revisions = new LiveRevisions();
  revisions.claims.remember(turn);
  const deliveries = await service.publishRisks(revisions, turn, result);
  expect(deliveries[0]?.surfaced).toBe(true);
  await service.publishRisks(revisions, turn, result);
  expect(published).toHaveLength(1);
  const checkpoint = checkpointSchema.parse(
    JSON.parse(
      JSON.stringify({
        version: 1,
        state: "complete",
        attempt: 0,
        outcome: revisions.snapshot(turn.utteranceId),
      })
    )
  );
  for (const span of claimSpans(turn.text)) {
    const restored = new LiveRevisions();
    restored.restore({ utterance: turn, checkpoint });
    const target = {
      utteranceId: turn.utteranceId,
      claimIndex: span.index,
      text: span.text,
    };
    expect(restored.hasVisibleWarning(target)).toBe(true);
    expect(await restored.correct(publisher, turn.sessionId, target)).toBe(
      true
    );
    expect(restored.hasVisibleWarning(target)).toBe(false);
  }
  expect(removed).toEqual([...published, ...published]);
});

test("a verified fee can establish an entitlement change without disclosing the figure or proving a price change", async () => {
  const ctx = delivery();
  const comparison = {
    ...proof,
    attribute: "entitlement",
    priorClause: 0,
    currentStatus: "assertion",
  };
  const risk = { ...conflict, comparison, ref: 0, claim: 1 };
  const assess = async (text: string) => {
    ctx.utterance = text;
    ctx[speechSource] = literalSource(ctx.triggerUtteranceId, text);
    return (await decide([risk], ctx)).result.response;
  };
  const terms =
    "Under our contract, recycling costs $65 per shipment. Recycling is included at no charge under our contract.";
  const fee = await assess(terms);
  expect(fee?.surfaceReason).toContain("per shipment");
  expect(fee?.surfaceReason).toContain("no charge");
  expect(JSON.stringify(fee)).not.toContain("$65");
  const money = {
    ...risk,
    comparison: { ...comparison, attribute: "price", quantity: "supported" },
  };
  const clarified = (await decide([money], ctx)).result.response;
  expect(clarified?.surfaceReason).toBe(fee?.surfaceReason);
  expect(clarified?.message).toBe("Clarify the charge");
  expect(clarified?.surfaceReason).toContain("Does the charge apply?");
  expect(clarified?.suggestion).toContain("whether");
  expect(
    (
      await decide(
        [{ ...risk, comparison: { ...comparison, conditions: "different" } }],
        ctx
      )
    ).result.response
  ).toBeNull();
  delete ctx[speechSource];
  expect((await decide([risk], ctx)).result.response).toBeNull();
  expect(await assess("Recycling costs $20. Recycling costs $80.")).toBeNull();
  expect(await assess("Recycling costs $0. Recycling is free.")).toBeNull();
  for (const text of [
    "Recycling costs $45. Recycling costs $45.",
    "The fee is $90. The fee is 80.",
    "The fee is $70. The fee is $90 per month.",
  ]) {
    await assess(text);
    expect((await decide([money], ctx)).result.response).toBeNull();
  }
});
