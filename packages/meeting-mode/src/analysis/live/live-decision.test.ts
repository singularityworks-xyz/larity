import { describe, expect, test } from "bun:test";
import { getMetricsSnapshot } from "../metrics";
import type { Tier4Context } from "../types";
import { buildDecisionAlert, LiveDecisionAnalyzer } from "./live-decision";
import { reviewDecision } from "./review-decision";
import { distinctRisks } from "./risk-batch";

function context(): Tier4Context {
  const speaker = {
    speakerId: "team",
    userId: "ada",
    name: "Ada",
    type: "TEAM" as const,
    confidence: 1,
    isCurrentUser: true,
    diarizationIndices: [0],
  };
  return {
    utterance: "We cannot deliver until June",
    triggerUtteranceId: "s:1",
    sessionId: "s",
    speaker,
    topicId: undefined,
    topicSummary: "Delivery",
    relevantConstraints: [],
    matchedCommitments: [],
    matchedHistoricalItems: [],
    tier1Result: {
      detections: [],
      blocklistHit: false,
      technicalHit: false,
      pricingHit: false,
    },
    tier2Classification: {
      intent: "general",
      commitmentType: null,
      tone: "neutral",
      riskSignals: [],
      extractedData: {},
      confidence: 0,
    },
    recentUtterances: [
      {
        utteranceId: "s:0",
        sessionId: "s",
        text: "We promise delivery in May",
        speaker,
        confidenceScore: 1,
        duration: 1,
        startOffset: 0,
        timestamp: 1,
        mergedCount: 1,
        wordCount: 6,
      },
    ],
  };
}

describe("bounded alert decisions", () => {
  test("builds an attributed contradiction from an existing evidence ID", () => {
    const alert = buildDecisionAlert(context(), {
      alertType: "self_contradiction",
      confidence: 0.95,
      severity: "high",
      evidenceId: "utterance:s:0",
    });
    expect(alert?.routing).toBe("personal");
    expect(alert?.targetUserId).toBe("ada");
    expect(alert?.surfaceReason).toContain("delivery in May");
    expect(alert?.suggestion).toContain("commitment");
  });

  test("rejects invented references and false speaker attribution", () => {
    const ctx = context();
    const decision = {
      alertType: "self_contradiction" as const,
      confidence: 0.99,
      severity: "high" as const,
      evidenceId: "invented",
    };
    expect(buildDecisionAlert(ctx, decision)).toBeNull();
    const earlier = ctx.recentUtterances[0];
    if (earlier) {
      earlier.speaker = {
        ...earlier.speaker,
        userId: undefined,
        speakerId: "other",
      };
    }
    ctx.speaker = { ...ctx.speaker, userId: undefined };
    expect(
      buildDecisionAlert(ctx, { ...decision, evidenceId: "utterance:s:0" })
    ).toBeNull();
  });

  test("does not label another team's statement as the speaker's own", () => {
    const ctx = context();
    const earlier = ctx.recentUtterances[0];
    if (earlier) {
      earlier.speaker = {
        ...earlier.speaker,
        userId: "bea",
        speakerId: "other-team",
      };
    }
    const alert = buildDecisionAlert(ctx, {
      alertType: "team_inconsistency",
      confidence: 0.9,
      severity: "high",
      evidenceId: "utterance:s:0",
    });
    expect(alert?.routing).toBe("shared");
  });

  test("compact provider returns no extraction and rejects unsafe output", async () => {
    const ctx = context();
    const analyzer = new LiveDecisionAnalyzer({
      grouped: false,
      invoke: () =>
        Promise.resolve({
          text: JSON.stringify({
            alertType: "self_contradiction",
            severity: "high",
            confidence: 0.95,
            evidenceId: "utterance:s:0",
          }),
          classification: null,
          response: null,
          promptTokens: 10,
          completionTokens: 5,
        }),
    });
    const result = await analyzer.analyze(
      ctx,
      { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
    expect(analyzer.requiresClassification).toBe(true);
    expect(result.classification).toBeNull();
    expect(result.response?.alertType).toBe("self_contradiction");
  });
});

test("only material risks with valid evidence can surface", () => {
  const ctx = context();
  const decision = {
    alertType: "policy_violation" as const,
    confidence: 0.99,
    severity: "critical" as const,
    evidenceId: "current",
  };
  expect(buildDecisionAlert(ctx, decision)).toBeNull();
  ctx.relevantConstraints.push({
    id: "nda",
    source: "preloaded",
    type: "legal",
    topicIds: [],
    confidence: 1,
    value: "Do not disclose pricing",
  });
  expect(
    buildDecisionAlert(ctx, { ...decision, evidenceId: "constraint:nda" })
      ?.routing
  ).toBe("shared");
  for (const alertType of [
    "missing_clarity",
    "tone_warning",
    "client_disengagement",
    "undiscussed_agenda",
    "pressure_detected",
  ] as const) {
    expect(buildDecisionAlert(ctx, { ...decision, alertType })).toBeNull();
  }
  expect(
    buildDecisionAlert(ctx, {
      ...decision,
      alertType: "risky_commitment",
      severity: "low",
    })
  ).toBeNull();
  ctx.speaker.userId = undefined;
  expect(
    buildDecisionAlert(ctx, { ...decision, alertType: "risky_commitment" })
  ).toBeNull();
});

test("two unknown voices do not prove a client backtracked", () => {
  const ctx = context();
  const anonymous = {
    ...ctx.speaker,
    userId: undefined,
    type: "EXTERNAL" as const,
    speakerId: "spk_1999",
    confidence: 0,
  };
  ctx.speaker = anonymous;
  const prior = ctx.recentUtterances[0];
  if (!prior) {
    throw new Error("Missing fixture");
  }
  prior.speaker = anonymous;
  expect(
    buildDecisionAlert(ctx, {
      alertType: "client_backtrack",
      confidence: 1,
      severity: "critical",
      evidenceId: "utterance:s:0",
    })
  ).toBeNull();
});

describe("Ember live evidence", () => {
  const evaluate = async (
    evidenceId: string,
    alertType = "self_contradiction"
  ) => {
    const ctx = context();
    let request = "";
    const analyzer = new LiveDecisionAnalyzer({
      grouped: false,
      provider: "meta",
      invoke: (prompt) => {
        request = prompt;
        return Promise.resolve({
          text: JSON.stringify({
            alertType,
            severity: "high",
            confidence: 0.96,
            evidenceId,
          }),
          promptTokens: 100,
          completionTokens: 30,
        });
      },
    });
    const result = await analyzer.analyze(
      ctx,
      { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
    return { request: JSON.parse(request), result };
  };
  test("keeps the current statement separate from historical risks and restores the prior speaker", async () => {
    const { request, result } = await evaluate("1");
    expect(request.CURRENT.text).toBe("We cannot deliver until June");
    expect(request.history.map((row: { text: string }) => row.text)).toEqual([
      "We promise delivery in May",
    ]);
    expect(result.response?.surfaceReason).toContain("delivery in May");
    expect(result.response?.targetUserId).toBe("ada");
    expect(result.promptTokens).toBe(100);
  });
  test("rejects current, noncanonical and unknown references for contradictions", async () => {
    for (const id of ["0", "01", "1e0", "20", "-1", "utterance:s:0"]) {
      expect((await evaluate(id)).result.response).toBeNull();
    }
  });
  test("a prior utterance cannot authorize a policy warning", async () => {
    expect(
      (await evaluate("1", "policy_violation")).result.response
    ).toBeNull();
  });
});

test("repair references resolve only to canonical earlier utterance IDs", async () => {
  for (const id of ["1", "01", "0", "2", "1e0", null]) {
    const ctx = context();
    ctx.utterance = "Sorry, I meant 8%.";
    const analyzer = new LiveDecisionAnalyzer({
      grouped: false,
      provider: "meta",
      invoke: () =>
        Promise.resolve({
          text: JSON.stringify({
            alertType: "none",
            severity: "low",
            confidence: 1,
            evidenceId: null,
            corrects: id,
          }),
          promptTokens: 1,
          completionTokens: 1,
        }),
    });
    const result = await analyzer.analyze(
      ctx,
      { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
    expect(result.correctedUtteranceId).toBe(id === "1" ? "s:0" : undefined);
  }
});

describe("independent claim decisions", () => {
  function evaluateBatch(
    risks: unknown[],
    provider: "meta" | "gemini" = "meta"
  ) {
    const ctx = context();
    ctx.utterance = "We cannot deliver until June. Give the hotel 15% off.";
    ctx.relevantConstraints = [
      {
        id: "preloaded-guardrail-rate",
        type: "policy",
        value: "Discount approval: No discounts above 10%",
        source: "preloaded",
        severity: "BLOCK",
        confidence: 1,
        topicIds: [],
      },
    ];
    const analyzer = new LiveDecisionAnalyzer({
      provider,
      grouped: true,
      invoke: async () => ({
        text: JSON.stringify({ risks }),
        promptTokens: 45,
        completionTokens: 18,
      }),
    });
    return analyzer.analyze(
      ctx,
      { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
  }
  const date = {
    kind: "self_contradiction",
    severity: "high",
    confidence: 0.96,
    claim: 0,
    ref: 1,
  };
  const discount = {
    kind: "policy_violation",
    severity: "critical",
    confidence: 0.95,
    claim: 1,
    ref: 2,
  };
  test("keeps distinct claims and evidence without leaking a personal sibling", async () => {
    for (const provider of ["gemini", "meta"] as const) {
      const result = await evaluateBatch([date, discount], provider);
      expect(result.responses?.map((r) => r.alertType)).toEqual([
        "self_contradiction",
        "policy_violation",
      ]);
      expect(result.responses?.[0]).toMatchObject({
        routing: "personal",
        targetUserId: "ada",
        claimIndex: 0,
      });
      expect(result.responses?.[1]).toMatchObject({
        routing: "shared",
        claimIndex: 1,
      });
      expect(result.responses?.[1]?.surfaceReason).not.toContain("June");
      expect(result.responses?.[0]?.surfaceReason).not.toContain("hotel");
      expect(result.promptTokens).toBe(45);
    }
  });
  test("isolates malformed, duplicate, out-of-bounds and unsupported siblings", async () => {
    const result = await evaluateBatch([
      date,
      date,
      { ...discount, claim: 2 },
      { ...discount, ref: 0 },
      { ...date, confidence: 0.25 },
      { kind: "invented" },
    ]);
    expect(result.responses?.map((r) => r.alertType)).toEqual([
      "self_contradiction",
    ]);
    expect(result.incomplete).toBe(true);
  });
  test("keeps separate statements of the same kind and rejects forged references", async () => {
    const promise = { ...date, kind: "risky_commitment", ref: 0 };
    const result = await evaluateBatch([
      promise,
      { ...promise, claim: 1 },
      { ...promise, ref: 1 },
    ]);
    expect(result.responses?.map((r) => r.claimIndex)).toEqual([0, 1]);
    expect(result.incomplete).toBe(true);
  });
  test("reports capacity overflow instead of treating a truncated list as complete", async () => {
    const result = await evaluateBatch(new Array(15).fill(date));
    expect(result.incomplete).toBe(true);
    expect(result.responses).toHaveLength(1);
  });
});

test("only confirms explicit corrections of retrieved claims with a complete validated decision", async () => {
  const candidate = {
    utteranceId: "s:0",
    claimIndex: 1,
    text: "Give the hotel an 18% discount.",
  };
  for (const [body, valid] of [
    [{ risks: [], corrects: [{ target: 0, confidence: 0.95 }] }, true],
    [{ risks: [], corrects: [{ target: 1, confidence: 0.95 }] }, false],
    [{ risks: [], corrects: [{ target: 0, confidence: 0.3 }] }, false],
    [
      {
        risks: [{ kind: "invalid" }],
        corrects: [{ target: 0, confidence: 1 }],
      },
      false,
    ],
    [{ risks: [] }, false],
    [{ risks: [], corrects: [{ target: -1, confidence: 1 }] }, false],
  ] as const) {
    const ctx = context();
    ctx.utterance = "Correction, I meant an 8% discount for the hotel.";
    ctx.correctionCandidates = [candidate];
    let asked = false;
    const analyzer = new LiveDecisionAnalyzer({
      grouped: true,
      provider: "meta",
      invoke: (prompt, _signal, revision) => {
        asked =
          revision &&
          prompt.includes(candidate.text) &&
          !prompt.includes(candidate.utteranceId);
        return Promise.resolve({
          text: JSON.stringify(body),
          promptTokens: 10,
          completionTokens: 10,
        });
      },
    });
    const result = await analyzer.analyze(
      ctx,
      { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
    expect(asked).toBe(true);
    expect(result.corrections ?? []).toEqual(valid ? [candidate] : []);
  }
});

describe("automatic guardrail categories", () => {
  const promise = {
    id: "support",
    name: "Implementation terms",
    ruleType: "CUSTOM",
    severity: "WARNING" as const,
    scope: "client" as const,
    clientId: "hotel",
  };
  const policy = {
    ...promise,
    id: "price",
    name: "Discount approval",
    scope: "organization" as const,
    clientId: null,
    severity: "BLOCK" as const,
  };
  function evaluate(
    risks: unknown[],
    anonymous = false,
    custom?: {
      text: string;
      description: string;
      keywords?: string[];
      name?: string;
    }
  ) {
    const ctx = context();
    if (anonymous) {
      ctx.speaker.userId = undefined;
    }
    ctx.recentUtterances = [];
    ctx.utterance =
      custom?.text ??
      "I guarantee free implementation support. Give the hotel an 18% discount.";
    const description =
      custom?.description ?? "Never guarantee free implementation support.";
    const keywords = custom?.keywords?.length
      ? `\nKeywords ${custom.keywords.join(", ")}`
      : "";
    const terms = { ...promise, name: custom?.name ?? promise.name };
    ctx.relevantConstraints = [terms, policy].map((guardrail, i) => ({
      id: `preloaded-guardrail-${guardrail.id}`,
      guardrail,
      source: "preloaded",
      severity: guardrail.severity,
      type: "policy",
      confidence: 1,
      topicIds: [],
      value: i
        ? "Discount approval: Discounts over 10% require approval."
        : `${guardrail.name}: ${description}${keywords}`,
    }));
    return new LiveDecisionAnalyzer({
      grouped: true,
      provider: "meta",
      invoke: async () => ({
        text: JSON.stringify({ risks }),
        promptTokens: 3,
        completionTokens: 5,
      }),
    }).analyze(
      ctx,
      { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
  }
  const builtIn = {
    kind: "risky_commitment",
    ref: 0,
    claim: 0,
    confidence: 0.95,
    severity: "high",
  };
  const custom = { ...builtIn, kind: "policy_violation", ref: 1 };
  const discount = { ...custom, claim: 1, ref: 2, severity: "medium" };
  test("one warning per rule using assigned category and configured severity", async () => {
    const result = await evaluate([custom, builtIn, discount]);
    expect(result.responses).toHaveLength(2);
    expect(result.responses?.[0]).toMatchObject({
      guardrail: promise,
      alertType: "risky_commitment",
      severity: "high",
      routing: "personal",
      targetUserId: "ada",
    });
    expect(result.responses?.[1]).toMatchObject({
      guardrail: policy,
      alertType: "policy_violation",
      severity: "critical",
      routing: "shared",
    });
    expect(result.responses?.[1]?.surfaceReason).not.toContain(
      "implementation"
    );
  });
  test("binds unambiguous built-in evidence to its rule even if the model cited current speech", async () => {
    expect((await evaluate([builtIn])).response?.guardrail).toEqual(promise);
  });
  test("a sensitive project label never widens private coaching", async () => {
    const terms = {
      text: "We guarantee delivery tomorrow.",
      description: "Never guarantee a delivery date for confidential projects.",
    };
    for (const risk of [custom, { ...builtIn, ref: 1 }]) {
      const item = await evaluate([risk], false, terms);
      expect(item.response).toMatchObject({
        alertType: "risky_commitment",
        routing: "personal",
        targetUserId: "ada",
      });
      expect((await evaluate([risk], true, terms)).responses).toEqual([]);
    }
  });
  test("a disclosure about commitments stays shared, even if indexing terms mention tone", async () => {
    const result = await evaluate([custom], false, {
      text: "I disclosed the delivery commitments.",
      description: "Do not disclose confidential delivery commitments.",
      keywords: ["aggressive tone"],
    });
    expect(result.response).toMatchObject({
      alertType: "information_risk",
      routing: "shared",
    });
  });
  test("an uncited partial match cannot lower a critical intrinsic risk", async () => {
    const result = await evaluate(
      [{ ...builtIn, severity: "critical" }],
      false,
      {
        text: "We guarantee paid implementation support in one hour.",
        description: "Never guarantee free implementation support.",
      }
    );
    expect(result.response).toMatchObject({
      severity: "critical",
      alertType: "risky_commitment",
      routing: "personal",
      evidenceId: "current",
    });
    expect(result.response?.guardrail).toBeUndefined();
  });
  test("indexing keywords cannot convert an approval rule into a personal warning", async () => {
    const result = await evaluate([custom], false, {
      text: "I approved that discount.",
      description: "Discounts require review.",
      name: "Guarantee review",
      keywords: ["guarantee", "discount"],
    });
    expect(result.response).toMatchObject({
      alertType: "policy_violation",
      routing: "shared",
    });
  });
  test("an incidental sensitivity term is not a disclosure action", async () => {
    const result = await evaluate([custom], false, {
      text: "I approved that contract.",
      description: "Confidential projects require written approval.",
    });
    expect(result.response).toMatchObject({
      alertType: "policy_violation",
      routing: "shared",
    });
  });
  test("a duplicate policy label cannot widen a private rule, even without a recipient", async () => {
    const terms = {
      text: "We guarantee delivery tomorrow. Give the hotel an 18% discount.",
      description: "Firm delivery dates require prior approval.",
    };
    const generic = { ...custom, confidence: 0.99 };
    const privateRisk = { ...builtIn, ref: 1 };
    const genericPage = await evaluate(
      [generic, { ...privateRisk, confidence: 0.1 }],
      false,
      terms
    );
    const privatePage = await evaluate([privateRisk], false, terms);
    expect(genericPage.response?.routing).toBe("shared");
    const acrossPages = distinctRisks([
      ...(genericPage.responses ?? []),
      ...(privatePage.responses ?? []),
    ]);
    expect(acrossPages.map((r) => r.routing)).toEqual(["personal"]);
    for (const risks of [
      [generic, privateRisk],
      [privateRisk, generic],
    ]) {
      const result = await evaluate([...risks, discount], false, terms);
      expect(result.responses?.map((r) => r.routing)).toEqual([
        "personal",
        "shared",
      ]);
      const anonymous = await evaluate([...risks, discount], true, terms);
      expect(anonymous.incomplete).toBe(true);
      expect(anonymous.responses?.map((r) => r.guardrail?.id)).toEqual([
        "price",
      ]);
    }
  });
  test("never publishes the private rule to teammates if identity is unavailable", async () => {
    expect(
      (await evaluate([custom, discount], true)).responses?.map(
        (r) => r.guardrail?.id
      )
    ).toEqual(["price"]);
  });
});

test("grouped requests share opaque speaker references without exposing internal IDs, names or duplicate state", async () => {
  const ctx = context();
  const turn = ctx.recentUtterances[0];
  if (!turn) {
    throw new Error("missing fixture");
  }
  ctx.speaker = {
    ...ctx.speaker,
    speakerId: "diarizer-person-a",
    userId: "raw-id-for-first-account",
    name: "Confidential Name",
  };
  ctx.recentUtterances = [
    { ...turn, speaker: { ...ctx.speaker, speakerId: "earlier-diarizer" } },
    {
      ...turn,
      utteranceId: "t2",
      speaker: { ...ctx.speaker, userId: "raw-id-for-another-account" },
    },
    {
      ...turn,
      utteranceId: "t3",
      speaker: {
        ...ctx.speaker,
        userId: undefined,
        type: "EXTERNAL",
        confidence: 0,
      },
    },
  ];
  let request = "";
  const analyzer = new LiveDecisionAnalyzer({
    grouped: true,
    provider: "meta",
    invoke: (prompt) => {
      request = prompt;
      return Promise.resolve({
        text: JSON.stringify({
          risks: [
            {
              kind: "self_contradiction",
              ref: 1,
              claim: 0,
              severity: "high",
              confidence: 1,
            },
          ],
        }),
        promptTokens: 10,
        completionTokens: 2,
      });
    },
  });
  const result = await analyzer.analyze(
    ctx,
    { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
    new AbortController().signal
  );
  expect(request).not.toContain("Confidential Name");
  expect(request).not.toContain("raw-id");
  expect(request).not.toContain("diarizer");
  const { history, CURRENT } = JSON.parse(request);
  expect(history.map((e: { text: string }) => e.text)).toEqual(
    ctx.recentUtterances.map((e) => e.text)
  );
  expect(history[0].speaker).toBe(CURRENT.speaker);
  expect(history[1].speaker).not.toBe(CURRENT.speaker);
  expect(history[2].speaker).toContain("UNKNOWN");
  expect(result.responses?.[0]?.targetUserId).toBe(ctx.speaker.userId);
});

test("unverified system audio alone cannot establish a client request for extra scope", () => {
  const ctx = context();
  ctx.speaker = {
    ...ctx.speaker,
    type: "EXTERNAL",
    userId: undefined,
    confidence: 0,
  };
  const choice = {
    alertType: "scope_creep" as const,
    confidence: 1,
    severity: "high" as const,
    evidenceId: "utterance:s:0",
  };
  expect(buildDecisionAlert(ctx, choice)).toBeNull();
  ctx.speaker.confidence = 1;
  expect(buildDecisionAlert(ctx, choice)?.routing).toBe("shared");
});

test("a follow-up needs model confirmation of the exact deferred action and grounded handoff", async () => {
  const ctx = context();
  const prior = ctx.recentUtterances[0];
  if (!prior) {
    throw new Error("Missing history");
  }
  prior.text = "We need to improve the invoice controls.";
  prior.topicId = "billing";
  ctx.utterance = "Over to you.";
  let prompt = "";
  const review = async (ref: number, claim = 0) => {
    const analyzer = new LiveDecisionAnalyzer({
      grouped: true,
      provider: "meta",
      invoke: (input) => {
        prompt = input;
        return Promise.resolve({
          text: JSON.stringify({
            risks:
              ref < 0
                ? []
                : [
                    {
                      kind: "missing_clarity",
                      ref,
                      claim,
                      severity: "medium",
                      confidence: 0.97,
                    },
                  ],
          }),
          promptTokens: 12,
          completionTokens: 10,
        });
      },
    });
    const result = await analyzer.analyze(
      ctx,
      { speaker: ctx.speaker, utterance: ctx.utterance, recentSameSpeaker: [] },
      new AbortController().signal
    );
    return result.responses;
  };
  expect(await review(-1)).toEqual([]);
  expect(JSON.parse(prompt).followUp).toEqual({ claim: 0, ref: 1 });
  expect(await review(0)).toEqual([]);
  expect(await review(1, 1)).toEqual([]);
  expect((await review(1))?.[0]).toMatchObject({
    alertType: "missing_clarity",
    evidenceId: "utterance:s:0",
    clarityTopicId: "billing",
    routing: "shared",
    severity: "medium",
  });
  ctx.utterance = "We should talk about the renewal separately.";
  expect((await review(0))?.[0]).toMatchObject({
    alertType: "missing_clarity",
    evidenceId: "current",
    routing: "shared",
    claimIndex: 0,
  });
  ctx.utterance = "We'll review the renewal today.";
  expect(await review(0)).toEqual([]);
  expect(JSON.parse(prompt).followUp).toBeUndefined();
});

test("trace distinguishes nomination, grounding and response gates across speakers", async () => {
  const ctx = context();
  const prior = ctx.recentUtterances[0];
  if (!prior) {
    throw new Error("Missing history");
  }
  prior.text = "We need to review the invoice corrections.";
  prior.topicId = "source-private-id";
  ctx.topicId = "next-private-id";
  ctx.recentUtterances.push({
    ...prior,
    utteranceId: "s:bridge",
    text: "We have five minutes left.",
    speaker: { ...prior.speaker, speakerId: "another", userId: "another" },
  });
  ctx.utterance = "Back to you.";
  const risk = {
    claim: 0,
    kind: "missing_clarity",
    confidence: 0.8,
    ref: 1,
    severity: "medium",
  };
  const run = async (text: string | null, grouped = true) => {
    const analyzer = new LiveDecisionAnalyzer({
      grouped,
      provider: "meta",
      invoke: (prompt) => {
        if (text === null) {
          return Promise.reject(new Error("private-provider-error"));
        }
        if (prompt.includes("followUpTrace")) {
          throw new Error("Diagnostics leaked to model");
        }
        return Promise.resolve({ text, promptTokens: 7, completionTokens: 4 });
      },
    });
    return await analyzer.analyze(
      ctx,
      { speaker: ctx.speaker, utterance: ctx.utterance, recentSameSpeaker: [] },
      new AbortController().signal
    );
  };
  for (const [raw, result] of [
    [JSON.stringify({ risks: [] }), "no_nomination"],
    [JSON.stringify({ risks: [{ ...risk, ref: 2 }] }), "invalid_citation"],
    [
      JSON.stringify({ risks: [{ ...risk, confidence: 0.79 }] }),
      "below_threshold",
    ],
    [JSON.stringify({ risks: [risk] }), "accepted"],
    [JSON.stringify({ risks: null }), "incomplete"],
    ["invalid-private-json", "incomplete"],
    [null, "request_failed"],
  ] as const) {
    const decision = await run(raw);
    expect(decision.followUpTrace).toEqual({
      gate: "handoff",
      intervening: 1,
      result,
    });
    expect(decision.response?.alertType === "missing_clarity").toBe(
      result === "accepted"
    );
  }
  expect((await run(null, false)).followUpTrace).toBeUndefined();
  ctx.recentUtterances = [];
  const silent = JSON.stringify({ risks: [] });
  expect((await run(silent)).followUpTrace).toEqual({ gate: "blocked" });
  ctx.utterance = "Let's review the invoice separately.";
  expect((await run(silent)).followUpTrace).toEqual({
    gate: "deferral",
    result: "no_nomination",
  });
  ctx.utterance = "Thank you.";
  expect((await run(silent)).followUpTrace).toBeUndefined();
});

test("review traces count only eligible primary requests and stay out of live reports", async () => {
  const ctx = context();
  ctx.utterance = "Let's take the invoice offline.";
  ctx.deferredGuardrails = [[]];
  const analyzer = new LiveDecisionAnalyzer({
    grouped: true,
    provider: "meta",
    invoke: () =>
      Promise.resolve({
        text: JSON.stringify({ risks: [] }),
        promptTokens: 3,
        completionTokens: 4,
      }),
  });
  const count = () =>
    getMetricsSnapshot().counters[
      "pipeline.review_follow_up_no_nomination_requests_total"
    ] ?? 0;
  const before = count();
  const result = await reviewDecision(
    analyzer,
    ctx,
    { speaker: ctx.speaker, utterance: ctx.utterance, recentSameSpeaker: [] },
    new AbortController().signal
  );
  expect(result.followUpTrace).toBeUndefined();
  expect(result.promptTokens).toBe(6);
  expect(count() - before).toBe(1);
});

describe("bounded background checks", () => {
  function setup() {
    const ctx = context();
    ctx.recentUtterances = [];
    ctx.utterance = "Give the client a discount of 17%.";
    const input = {
      utterance: ctx.utterance,
      speaker: ctx.speaker,
      recentSameSpeaker: [],
    };
    const signal = new AbortController().signal;
    const rules: Tier4Context["relevantConstraints"] = Array.from(
      { length: 10 },
      (_, i) => ({
        id: `policy-${i}`,
        source: "preloaded",
        type: "policy",
        severity: "BLOCK",
        confidence: 1,
        value: `Do not give a discount without approval ${i}`,
        topicIds: [],
        guardrail: {
          id: `r${i}`,
          name: `Policy ${i}`,
          severity: "BLOCK",
          ruleType: "CUSTOM",
          scope: "organization",
          clientId: null,
        },
      })
    );
    ctx.relevantConstraints = rules.slice(0, 9);
    ctx.deferredGuardrails = [rules.slice(9)];
    return { ctx, input, signal };
  }
  const violation = (ref: number) => ({
    kind: "policy_violation",
    claim: 0,
    ref,
    severity: "critical",
    confidence: 1,
  });
  function fake(pages: unknown[][], prompts: string[]) {
    return new LiveDecisionAnalyzer({
      provider: "meta",
      grouped: true,
      invoke: (p) => {
        prompts.push(p);
        return Promise.resolve({
          text: JSON.stringify({ risks: pages.shift() }),
          promptTokens: 13,
          completionTokens: 8,
        });
      },
    });
  }
  const first = Array.from({ length: 8 }, (_, i) => violation(i + 1));
  test("live issues only one request and marks incomplete coverage until the remaining rules are checked", async () => {
    const { ctx, input, signal } = setup();
    const prompts: string[] = [];
    const result = await fake([[violation(1)]], prompts).analyze(
      ctx,
      input,
      signal
    );
    expect(result.incomplete).toBe(true);
    expect(result.responses?.[0]?.guardrail?.id).toBe("r0");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain("approval 9");
  });
  test("a full risk list continues by evidence address then checks the next rules, measuring each request", async () => {
    const { ctx, input, signal } = setup();
    const prompts: string[] = [];
    const analyzer = fake([first, [violation(9)], [violation(1)]], prompts);
    const result = await reviewDecision(analyzer, ctx, input, signal);
    expect(prompts).toHaveLength(3);
    expect(
      JSON.parse(prompts[1]?.split("\n").at(-1) ?? "{}").reviewed
    ).toHaveLength(8);
    expect(prompts[2]).toContain("approval 9");
    expect(prompts[2]).not.toContain("approval 0");
    expect(result.incomplete).toBeFalsy();
    expect(result.promptTokens).toBe(39);
    expect(result.completionTokens).toBe(24);
    expect(result.responses?.map((r) => r.guardrail?.id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `r${i}`)
    );
  });
  test("a repeated full page, invalid page or exhausted request budget stays unresolved", async () => {
    for (const pages of [
      [first, first],
      [first, [violation(44)]],
      Array.from({ length: 30 }, () => []),
    ]) {
      const { ctx, input, signal } = setup();
      if (pages.length > 2) {
        ctx.deferredGuardrails = Array.from(
          { length: 24 },
          () => ctx.relevantConstraints
        );
      }
      const prompts: string[] = [];
      const result = await reviewDecision(
        fake(pages, prompts),
        ctx,
        input,
        signal
      );
      expect(result.incomplete).toBe(true);
      expect(result.corrections).toBeUndefined();
      expect(prompts.length).toBeLessThanOrEqual(6);
      expect(result.promptTokens).toBe(prompts.length * 13);
    }
  });
});

describe("bounded retries on urgent live decisions", () => {
  function exercise(
    error: Error,
    options: {
      priority?: boolean;
      repeat?: boolean;
      timeoutMs?: number;
      signal?: AbortSignal;
    } = {}
  ) {
    const ctx = context();
    let attempts = 0;
    const analyzer = new LiveDecisionAnalyzer({
      provider: "meta",
      grouped: true,
      timeoutMs: options.timeoutMs ?? 3500,
      invoke: () => {
        attempts++;
        if (options.repeat || attempts === 1) {
          return Promise.reject(error);
        }
        return Promise.resolve({
          text: '{"risks":[]}',
          promptTokens: 76,
          completionTokens: 8,
        });
      },
    });
    const run = () =>
      analyzer.analyze(
        ctx,
        {
          utterance: ctx.utterance,
          speaker: ctx.speaker,
          recentSameSpeaker: [],
        },
        options.signal ?? new AbortController().signal,
        options.priority === false ? undefined : { urgent: true }
      );
    return { run, attempts: () => attempts };
  }
  const unavailable = Object.assign(new Error("unavailable"), { status: 503 });
  test("one transient refusal can succeed in the original deadline with only returned usage", async () => {
    const call = exercise(unavailable);
    const result = await call.run();
    expect(call.attempts()).toBe(2);
    expect(result.incomplete).not.toBe(true);
    expect(result.promptTokens).toBe(76);
    expect(result.completionTokens).toBe(8);
  });
  test("failed retries still mark the evaluation incomplete for durable recovery", async () => {
    const call = exercise(Object.assign(new Error("busy"), { status: 429 }), {
      repeat: true,
    });
    expect((await call.run()).incomplete).toBe(true);
    expect(call.attempts()).toBe(2);
  });
  test("never retries ordinary or background work, invalid requests, quota exhaustion, or an insufficient deadline", async () => {
    for (const call of [
      exercise(unavailable, { priority: false }),
      exercise(unavailable, { timeoutMs: 400 }),
      exercise(Object.assign(new Error("bad auth"), { status: 401 })),
      exercise(
        Object.assign(new Error("quota"), {
          status: 429,
          code: "insufficient_quota",
        })
      ),
      exercise(
        Object.assign(new Error("overloaded"), {
          status: 503,
          headers: new Headers({ "x-should-retry": "false" }),
        })
      ),
      exercise(new SyntaxError("bad JSON")),
    ]) {
      expect((await call.run()).incomplete).toBe(true);
      expect(call.attempts()).toBe(1);
    }
  });
  test("honors provider cooldown on subsequent work when a live retry cannot fit", async () => {
    const call = exercise(
      Object.assign(new Error("busy"), {
        status: 429,
        headers: new Headers({ "Retry-After": "8" }),
      })
    );
    expect((await call.run()).incomplete).toBe(true);
    expect((await call.run()).incomplete).toBe(true);
    expect(call.attempts()).toBe(1);
  });
  test("aborting a meeting during backoff prevents the delayed provider invocation", async () => {
    const controller = new AbortController();
    const call = exercise(unavailable, { signal: controller.signal });
    const pending = call.run();
    setTimeout(() => controller.abort(), 15);
    expect((await pending).incomplete).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(call.attempts()).toBe(1);
  });
});

describe("effective periods in raw contradiction evidence", () => {
  function evaluate(prior: string, current: string, external = true) {
    const ctx = context();
    if (external) {
      ctx.speaker = {
        ...ctx.speaker,
        type: "EXTERNAL",
        userId: undefined,
        isCurrentUser: false,
      };
    }
    ctx.utterance = current;
    ctx.recentUtterances = ctx.recentUtterances.map((turn) => ({
      ...turn,
      text: prior,
      speaker: ctx.speaker,
    }));
    const analyzer = new LiveDecisionAnalyzer({
      provider: "meta",
      grouped: true,
      invoke: () =>
        Promise.resolve({
          text: JSON.stringify({
            risks: [
              {
                kind: external ? "client_backtrack" : "self_contradiction",
                severity: "high",
                confidence: 0.99,
                claim: 0,
                ref: 1,
              },
            ],
          }),
          promptTokens: 33,
          completionTokens: 16,
        }),
    });
    return analyzer.analyze(
      ctx,
      { utterance: current, speaker: ctx.speaker, recentSameSpeaker: [] },
      new AbortController().signal
    );
  }
  test("a reported history and a later target can both be true", async () => {
    for (const [old, current] of [
      [
        "Historically, we raised the threshold to twelve after demand grew.",
        "Eight is the goal going forward.",
      ],
      [
        "Last quarter we charged twenty dollars per seat.",
        "The current price is fifteen dollars per seat.",
      ],
      ["We used to ship in three days.", "We now ship within two days."],
      [
        "The old target was 50 percent.",
        "From now on the target is 55 percent.",
      ],
    ] as const) {
      for (const external of [true, false]) {
        const result = await evaluate(old, current, external);
        expect(result.responses).toEqual([]);
        expect(result.incomplete).not.toBe(true);
      }
    }
  });
  test("a statement of shared understanding does not reverse an earlier factual explanation", async () => {
    const prior =
      "We report both conversion and retention as quarterly metrics.";
    for (const current of [
      "That is my understanding too.",
      "That's my reading as well.",
      "Their explanation matches my understanding.",
      "Alex’s reasoning is my my understanding as well.",
    ]) {
      for (const external of [true, false]) {
        const result = await evaluate(prior, current, external);
        expect(result.responses).toEqual([]);
        expect(result.incomplete).not.toBe(true);
      }
    }
  });

  test("a change of position or a concrete condition still receives review", async () => {
    for (const [prior, current] of [
      ["I reject that interpretation.", "That is my understanding too."],
      ["That was never my understanding.", "That’s my understanding."],
      ["Only a fixed fee was acceptable.", "That is not my understanding."],
      ["We agreed to the lower fee.", "That is my understanding too."],
      [
        "We need access in August.",
        "My understanding is we can wait until October.",
      ],
      [
        "We deliver in July.",
        "That is my understanding only if we ship in September.",
      ],
      [
        "We can only offer a fixed rate.",
        "That is my understanding, but I need a variable rate.",
      ],
    ] as const) {
      expect((await evaluate(prior, current)).response?.alertType).toBe(
        "client_backtrack"
      );
    }
  });
  test("a new statement can still violate an active agreement or deny a prior fact", async () => {
    for (const [old, current] of [
      [
        "Last quarter we signed a fixed price of twenty dollars through December.",
        "The current price is fifteen dollars per seat.",
      ],
      [
        "Historically the fee was high. We agreed to hold it at eight through June.",
        "Going forward I will charge twelve.",
      ],
      ["We used to ship in three days.", "We never shipped in three days."],
      [
        "We accepted these terms yesterday.",
        "I now refuse to accept these terms.",
      ],
      [
        "Last year the target was twenty. This year the target is thirty.",
        "The current target is thirty-five.",
      ],
      ["We promise delivery in May.", "We now cannot deliver before June."],
    ] as const) {
      expect((await evaluate(old, current)).response?.alertType).toBe(
        "client_backtrack"
      );
    }
  });
});
