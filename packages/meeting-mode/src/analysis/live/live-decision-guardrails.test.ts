import { describe, expect, test } from "bun:test";
import type { Tier4Context } from "../types";
import { checkpointSchema } from "./checkpoints";
import { LiveDecisionAnalyzer } from "./live-decision";
import { context } from "./live-decision.fixture";
import { reviewDecision } from "./review-decision";
import { distinctRisks } from "./risk-batch";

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
    const overflow = await evaluate(
      [generic, ...new Array(7).fill(discount), privateRisk],
      false,
      terms
    );
    expect(overflow.incomplete).toBe(true);
    expect(overflow.responses?.map((r) => r.guardrail?.id)).toEqual(["price"]);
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
  test("an oversized list still schedules continuation from only the eight evaluated addresses", async () => {
    const { ctx, input, signal } = setup();
    const prompts: string[] = [];
    const result = await fake([[...first, violation(9)]], prompts).analyze(
      ctx,
      input,
      signal
    );
    expect(result.incomplete).toBe(true);
    expect(result.more).toHaveLength(8);
    expect(result.responses).toHaveLength(8);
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
  test("resumes after six requests from a persisted checkpoint without losing validated decisions", async () => {
    const { ctx, input, signal } = setup();
    const rules = [
      ...ctx.relevantConstraints,
      ...(ctx.deferredGuardrails?.[0] ?? []),
    ];
    ctx.relevantConstraints = rules.slice(0, 1);
    ctx.deferredGuardrails = rules.slice(1).map((rule) => [rule]);
    const before: string[] = [];
    const partial = await reviewDecision(
      fake(
        Array.from({ length: 6 }, () => [violation(1)]),
        before
      ),
      ctx,
      input,
      signal
    );
    expect(partial.incomplete).toBe(true);
    expect(partial.responses).toBeUndefined();
    const row = checkpointSchema.parse(
      JSON.parse(
        JSON.stringify({
          version: 1,
          attempt: 2,
          state: "deferred",
          reason: "policy_page",
          reviewProgress: partial.reviewProgress,
        })
      )
    );
    expect(row.reviewProgress?.page).toBe(6);
    const after: string[] = [];
    const final = await reviewDecision(
      fake(
        Array.from({ length: 4 }, () => [violation(1)]),
        after
      ),
      JSON.parse(JSON.stringify(ctx)),
      input,
      signal,
      undefined,
      row.reviewProgress
    );
    expect(before).toHaveLength(6);
    expect(after).toHaveLength(4);
    expect(after[0]).toContain("approval 6");
    expect(after[0]).not.toContain("approval 0");
    expect(final.incomplete).toBe(false);
    expect(final.responses?.map((r) => r.guardrail?.id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `r${i}`)
    );
    expect(final.promptTokens).toBe(4 * 13);

    const changedPolicy = {
      ...ctx,
      relevantConstraints: ctx.relevantConstraints.map((rule) => ({
        ...rule,
        value: "Updated policy after the checkpoint",
      })),
    };
    for (const changed of [
      changedPolicy,
      { ...ctx, speaker: { ...ctx.speaker, userId: "other" } },
      { ...ctx, utterance: "Revised speech invalidates prior findings" },
    ]) {
      const prompts: string[] = [];
      const revised = await reviewDecision(
        fake([[]], prompts),
        changed,
        input,
        signal,
        undefined,
        row.reviewProgress
      );
      expect(prompts[0]).not.toContain("approval 6");
      expect(revised.reviewProgress?.page).toBe(1);
      expect(revised.reviewProgress?.responses).toEqual([]);
    }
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
