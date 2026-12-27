import { expect, test } from "bun:test";
import { getMetricsSnapshot } from "../metrics";
import { LiveDecisionAnalyzer } from "./live-decision";
import { context } from "./live-decision.fixture";
import { reviewDecision } from "./review-decision";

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
