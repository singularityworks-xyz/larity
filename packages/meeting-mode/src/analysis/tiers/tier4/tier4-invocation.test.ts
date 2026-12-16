import { describe, expect, test } from "bun:test";
import type { Tier4Context } from "../../types";
import { Tier4DeepReasoner } from "./tier4";

const context: Tier4Context = {
  utterance: "A statement",
  sessionId: "",
  triggerUtteranceId: "u",
  topicSummary: "",
  topicId: undefined,
  speaker: {
    speakerId: "s",
    name: "Ada",
    type: "TEAM",
    confidence: 1,
    isCurrentUser: true,
    diarizationIndices: [0],
  },
  relevantConstraints: [],
  matchedCommitments: [],
  matchedHistoricalItems: [],
  recentUtterances: [],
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
};
const valid = JSON.stringify({
  alertType: "none",
  confidence: 0.9,
  shouldSurface: false,
  reasoning: "none",
  routing: "shared",
  severity: "low",
  message: "none",
});

describe("tier 4 invocation isolation", () => {
  test("concurrent invocations and a later failure keep their own token usage", async () => {
    const first = Promise.withResolvers<{
      text: string;
      promptTokens: number;
      completionTokens: number;
    }>();
    const second = Promise.withResolvers<{
      text: string;
      promptTokens: number;
      completionTokens: number;
    }>();
    let calls = 0;
    const reasoner = new Tier4DeepReasoner({
      timeoutMs: 1000,
      invoke: () => {
        calls++;
        if (calls === 1) {
          return first.promise;
        }
        if (calls === 2) {
          return second.promise;
        }
        return Promise.reject(new Error("offline"));
      },
    });
    const a = reasoner.reason(context);
    const b = reasoner.reason(context);
    second.resolve({ text: valid, promptTokens: 200, completionTokens: 20 });
    expect((await b).tokenCount).toBe(220);
    first.resolve({ text: valid, promptTokens: 100, completionTokens: 10 });
    expect((await a).tokenCount).toBe(110);
    expect((await reasoner.reason(context)).tokenCount).toBe(0);
  });

  test("deadline settles even when injected provider ignores cancellation", async () => {
    let signal: AbortSignal | undefined;
    const held = Promise.withResolvers<string>();
    const reasoner = new Tier4DeepReasoner({
      timeoutMs: 10,
      invoke: (_prompt, _timeout, abortSignal) => {
        signal = abortSignal;
        return held.promise;
      },
    });
    const result = await reasoner.reason(context);
    expect(signal?.aborted).toBe(true);
    expect(result.response).toBeNull();
    expect(result.tokenCount).toBe(0);
    held.resolve(valid);
  });

  test("keeps usage on invalid response and supports injected string responses", async () => {
    let call = 0;
    const reasoner = new Tier4DeepReasoner({
      invoke: () => {
        call++;
        return Promise.resolve(
          call === 1
            ? { text: "{}", promptTokens: 7, completionTokens: 3 }
            : valid
        );
      },
    });
    const invalid = await reasoner.reason(context);
    expect(invalid.response).toBeNull();
    expect(invalid.tokenCount).toBe(10);
    const parsed = await reasoner.reason(context);
    expect(parsed.response?.alertType).toBe("none");
    expect(parsed.tokenCount).toBe(0);
  });
});
