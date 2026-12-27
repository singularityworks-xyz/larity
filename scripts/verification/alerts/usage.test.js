import { expect, test } from "bun:test";
import { CostManager } from "../../../packages/meeting-mode/src/cost/manager";
import { costEstimate, providerPreflight } from "./usage.js";

test("estimate both speech streams and split measured model tokens, without estimating the unmetered tail", () => {
  const cost = costEstimate({
    seconds: 3600,
    language: "multi",
    counters: {
      "pipeline.live_decision_requests_total": 2,
      "pipeline.live_decision_input_tokens_total": 1_000_000,
      "pipeline.live_decision_output_tokens_total": 200_000,
      "pipeline.live_classifier_requests_total": 2,
      "pipeline.live_classifier_input_tokens_total": 1_000_000,
      "pipeline.live_classifier_degraded_total": 1,
    },
  });
  expect(cost).toMatchObject({
    decisionUsd: 0.14,
    classifierUsd: 0.07,
    transcriptionUsd: 0.936,
    meetingHourUsd: 1.146,
    billingUsd: null,
    embeddingsUsd: null,
    infrastructureUsd: null,
  });
  expect(cost.degradedClassifications).toBe(1);
  expect(
    costEstimate({ seconds: 1800, language: "en", counters: {} })
      .transcriptionUsd
  ).toBe(0.408);
  expect(() =>
    costEstimate({ seconds: 0, language: "en", counters: {} })
  ).toThrow();
  expect(() =>
    costEstimate({
      seconds: 60,
      language: "multi",
      counters: { "pipeline.live_classifier_input_tokens_total": -1 },
    })
  ).toThrow();
});

test("100 live rooms cannot be admitted by default or by incomplete account evidence", () => {
  const preflight = providerPreflight();
  expect(preflight.required).toMatchObject({
    streams: 200,
    diarizedStreams: 200,
    requestsPerMinute: 12_000,
  });
  expect(preflight.sufficient).toBe(false);
  expect(preflight.estimatedUsd).toBeGreaterThan(93.6);
  expect(preflight.required.tokensPerMinute).toBeGreaterThan(4_000_000);
  expect(
    providerPreflight({ limits: { ...preflight.required }, verified: false })
      .sufficient
  ).toBe(false);
  expect(
    providerPreflight({ limits: { ...preflight.required }, verified: true })
      .sufficient
  ).toBe(true);
  expect(
    providerPreflight({
      limits: { ...preflight.required, streams: 199 },
      verified: true,
    }).sufficient
  ).toBe(false);
  expect(() => providerPreflight({ limits: {}, verified: true })).toThrow();
  expect(() => providerPreflight({ meetingCount: 0 })).toThrow();
  expect(() => providerPreflight({ turnsPerMinute: Number.NaN })).toThrow();
});

test("count transport retries, provider pauses and unknown charges without double billing a completed decision", () => {
  const cost = costEstimate({
    seconds: 60,
    language: "en",
    counters: {
      "pipeline.live_decision_requests_total": 5,
      "pipeline.decision_requests_total": 6,
      "pipeline.decision_cooldown_total": 1,
      "pipeline.decision_retries_total": 2,
      "pipeline.decision_unmetered_failures_total": 2,
      "pipeline.live_decision_input_tokens_total": 1_000_000,
    },
  });
  expect(cost).toMatchObject({
    decisionEvaluations: 5,
    decisionRequests: 6,
    decisionRetries: 2,
    decisionCooldowns: 1,
    decisionUnmeteredFailures: 2,
    decisionUsd: 0.07,
    unmeteredRequestsUsd: null,
  });
  const legacy = costEstimate({
    seconds: 60,
    language: "en",
    counters: { "pipeline.live_decision_requests_total": 3 },
  });
  expect(legacy.decisionRequests).toBe(3);
  expect(legacy.decisionUnmeteredFailures).toBeNull();
});

test("a late usage acknowledgement cannot recreate closed meeting or track caches", async () => {
  const delayed = Promise.withResolvers();
  const session = "test-reconnect";
  let first = true;
  const costs = new CostManager({
    get: async () => null,
    eval: (_script, _size, key, _owner, amount) => {
      if (first && key === `meeting:cost:${session}`) {
        first = false;
        return delayed.promise;
      }
      return Promise.resolve(amount);
    },
  });
  const pending = costs.recordCost(session, 1e6, 0, "gemini-3.1-flash-lite", {
    trackAs: "analysis",
  });
  expect(first).toBe(false);
  await costs.closeSession(session);
  delayed.resolve("0.25");
  expect(await pending).toBe(0.25);
  expect(await costs.getSessionCost(session)).toBe(0);
  expect(await costs.getTrackedCost(session, "analysis")).toBe(0);
});
