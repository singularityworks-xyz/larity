import { describe, expect, mock, test } from "bun:test";
import OpenAI from "openai";
import { getMetricsSnapshot } from "../../metrics";
import type { Tier2Input } from "../../types";
import { Tier2Classifier } from "./tier2";

function makeInput(): Tier2Input {
  return {
    recentSameSpeaker: [],
    speaker: {
      confidence: 0.9,
      diarizationIndices: [0],
      isCurrentUser: false,
      name: "Tester",
      speakerId: "spk_0",
      type: "TEAM",
      userId: "u1",
    },
    utterance: "we will deliver the release by Friday",
  };
}

const VALID_CLASSIFICATION = JSON.stringify({
  commitmentType: null,
  confidence: 0.9,
  extractedData: {},
  intent: "concern",
  riskSignals: ["test risk"],
  tone: "neutral",
});

describe("Tier2Classifier fallback", () => {
  test("provider failure stops deep reasoning and marks fallback", async () => {
    const tier2 = new Tier2Classifier({
      invoke: () => Promise.reject(new Error("timeout of 3000ms exceeded")),
      timeoutMs: 50,
    });

    const outcome = await tier2.classify(makeInput());

    expect(outcome.isFallback).toBe(true);
    expect(outcome.shouldStopForDeepReasoning).toBe(true);
    expect(outcome.classification.intent).toBe("general");
    expect(outcome.classification.confidence).toBe(0);
  });

  test("invalid schema stops deep reasoning and marks fallback", async () => {
    const tier2 = new Tier2Classifier({
      invoke: () =>
        Promise.resolve({
          completionTokens: 1,
          promptTokens: 1,
          text: "not json at all",
        }),
      timeoutMs: 1000,
    });

    const outcome = await tier2.classify(makeInput());

    expect(outcome.isFallback).toBe(true);
    expect(outcome.shouldStopForDeepReasoning).toBe(true);
  });

  test("successful classification is not a fallback", async () => {
    const tier2 = new Tier2Classifier({
      invoke: () =>
        Promise.resolve({
          completionTokens: 5,
          promptTokens: 50,
          text: VALID_CLASSIFICATION,
        }),
      timeoutMs: 1000,
    });

    const outcome = await tier2.classify(makeInput());

    expect(outcome.isFallback).toBe(false);
    expect(outcome.classification.intent).toBe("concern");
  });
});

test("malformed and empty classifier responses retain known provider usage without widening reasoning", async () => {
  for (const text of [
    "private-invalid-json",
    "",
    '{"intent":"private-invalid-schema"}',
  ]) {
    const provider = new Tier2Classifier({
      invoke: () =>
        Promise.resolve({ text, promptTokens: 121, completionTokens: 15 }),
    });
    const result = await provider.classify(makeInput());
    expect(result).toMatchObject({
      failure: "invalid_response",
      isFallback: true,
      promptTokens: 121,
      completionTokens: 15,
      shouldStopForDeepReasoning: true,
      classification: { confidence: 0 },
    });
    expect(JSON.stringify(result)).not.toContain("private-invalid");
  }
});

test("classify a timeout by the provider signal instead of elapsed time", async () => {
  const timeouts = () =>
    getMetricsSnapshot().counters["pipeline.tier2_timeouts_total"] ?? 0;
  const before = timeouts();
  for (const [failure, error] of [
    [
      "rate_limited",
      Object.assign(new Error("private-error"), { status: 429 }),
    ],
    ["provider_error", new Error("private-error")],
    ["timeout", new OpenAI.APIConnectionTimeoutError()],
  ] as const) {
    const provider = new Tier2Classifier({
      timeoutMs: failure === "timeout" ? 3000 : 1,
      invoke: async () => {
        if (failure !== "timeout") {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw error;
      },
    });
    const result = await provider.classify(makeInput());
    expect(result.failure).toBe(failure);
    expect(result.isFallback).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private-error");
  }
  expect(timeouts() - before).toBe(1);
});

test("a classifier outage reports one health warning per scoped failure without exposing the utterance", async () => {
  const publishWarning = mock(() => Promise.resolve());
  const tier2 = new Tier2Classifier({
    invoke: () => Promise.reject(new Error("upstream failure")),
    publishWarning,
  });
  const input = makeInput();
  await tier2.classify(input);
  expect(publishWarning).not.toHaveBeenCalled();
  const decision = await tier2.classify(input, "meeting");
  expect(decision.isFallback).toBe(true);
  expect(publishWarning).toHaveBeenCalledTimes(1);
  expect(publishWarning).toHaveBeenCalledWith(
    "meeting",
    expect.objectContaining({ severity: "warning" })
  );
  expect(JSON.stringify(publishWarning.mock.calls)).not.toContain(
    input.utterance
  );
});

test("live request budget is per call and session cancellation is silent", async () => {
  const controller = new AbortController();
  const publishWarning = mock(async () => undefined);
  const budgets: number[] = [];
  const tier2 = new Tier2Classifier({
    timeoutMs: 3000,
    publishWarning,
    invoke: async (_, timeoutMs, signal) => {
      budgets.push(timeoutMs);
      await Promise.resolve();
      if (signal) {
        controller.abort();
        signal.throwIfAborted();
      }
      return {
        text: VALID_CLASSIFICATION,
        promptTokens: 1,
        completionTokens: 2,
      };
    },
  });
  await expect(
    tier2.classify(makeInput(), "room", {
      signal: controller.signal,
      timeoutMs: 4600,
    })
  ).rejects.toThrow();
  await tier2.classify(makeInput(), "room");
  expect(budgets).toEqual([4600, 3000]);
  expect(publishWarning).not.toHaveBeenCalled();
});

test("live budget bounds even a classifier that ignores cancellation", async () => {
  const classifier = new Tier2Classifier({
    invoke: () => new Promise(() => undefined),
  });
  const result = await classifier.classify(makeInput(), undefined, {
    signal: new AbortController().signal,
    timeoutMs: 15,
  });
  expect(result.failure).toBe("timeout");
}, 300);
