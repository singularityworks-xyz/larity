import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  analysis,
  deferred,
  fixture,
  until,
  utterance,
} from "./engine-live.fixture";
import type { LiveAnalysis } from "./live/live-analyzer";
import { createLiveTier2Enricher } from "./live/tier2-enrichment";
import { getMetricsSnapshot, resetMetrics } from "./metrics";
import { PreFilter } from "./pre-filter";
import { Tier1StructuralDetector } from "./tiers/tier1/tier1";
import type { Tier2InvokeResult } from "./tiers/tier2/tier2";

describe("single-call live pipeline", () => {
  test("omitting the analyzer defaults to live even with the retired mode variable", async () => {
    const previous = process.env.MEETING_PIPELINE_MODE;
    process.env.MEETING_PIPELINE_MODE = "legacy";
    try {
      const { engine, costManager, tier4Invoke } = fixture(undefined);
      costManager._seedCost("live-test", 2);
      const result = await engine.evaluateUtterance(utterance(0));
      expect(result.mode).toBe("live");
      expect(result.runTier4).toBe(false);
      expect(tier4Invoke).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) {
        delete process.env.MEETING_PIPELINE_MODE;
      } else {
        process.env.MEETING_PIPELINE_MODE = previous;
      }
    }
  });

  beforeEach(resetMetrics);

  test("retired configuration cannot divert a live meeting to speculative processing", async () => {
    const analyze = mock(async () => analysis());
    const f = fixture(
      { analyze },
      { retiredOptions: { offlineLegacyMode: true } }
    );
    const result = await f.engine.evaluateUtterance(utterance(0));
    expect(result.mode).toBe("live");
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(f.tier2Invoke).not.toHaveBeenCalled();
    expect(f.tier4Invoke).not.toHaveBeenCalled();
  });

  test("retrieves org evidence before one analysis and preserves extraction fields", async () => {
    const f = fixture({
      analyze: (context, input) => {
        expect(context.matchedHistoricalItems[0]?.item).toBe(
          "Migration delivery is May"
        );
        expect(input.knownClientMembers?.[0]?.name).toBe("Grace");
        return Promise.resolve(analysis());
      },
    });
    const result = await f.engine.evaluateUtterance(utterance(0), {
      queuedAtMs: Date.now(),
    });
    expect(f.alerts).toHaveLength(1);
    expect(f.alerts[0]?.targetUserId).toBe("ada");
    expect(f.persisted[0]).toMatchObject({
      extractedData: {
        deadline: "June",
        amount: 4000,
        currency: "USD",
        quantity: 2,
        scope: ["migration"],
      },
    });
    expect(f.tier2Invoke).not.toHaveBeenCalled();
    expect(f.tier4Invoke).not.toHaveBeenCalled();
    expect(result.latencies.analysisMs).toBeDefined();
    expect(
      getMetricsSnapshot().histograms["pipeline.utterance_to_alert_ms"]?.count
    ).toBe(1);
  });

  test("a ready alert bypasses a slow earlier request; commits stay ordered and concurrency is bounded", async () => {
    const first = deferred<LiveAnalysis>();
    const second = deferred<LiveAnalysis>();
    let calls = 0;
    const f = fixture({
      analyze: () => {
        calls += 1;
        if (calls === 1) {
          return first.promise;
        }
        if (calls === 2) {
          return second.promise;
        }
        return Promise.resolve(analysis());
      },
    });
    for (let index = 0; index < 3; index++) {
      f.engine.evaluateUtteranceQueued(utterance(index));
    }
    await until(() => calls === 2);
    expect(f.hydrate).toHaveBeenCalledTimes(1);
    const secondResult = analysis();
    if (secondResult.classification) {
      secondResult.classification.topicDelta = { labelHint: "second" };
    }
    second.resolve(secondResult);
    await until(() => f.alerts.length === 1);
    expect(f.alerts[0]?.triggerUtteranceId).toBe("live-test:1");
    expect(f.commits).toEqual([]);
    expect(calls).toBe(2);
    const firstResult = analysis();
    if (firstResult.classification) {
      firstResult.classification.topicDelta = { labelHint: "first" };
    }
    first.resolve(firstResult);
    await f.engine.waitForIdle("live-test");
    expect(calls).toBe(3);
    expect(f.commits.slice(0, 2)).toEqual(["first", "second"]);
    expect(f.alerts).toHaveLength(3);
  });

  test("recent raw speech remains evidence before extraction; future and current lines are excluded", async () => {
    const earlier = utterance(0, "We promised the client delivery in May");
    const current = utterance(1);
    const later = utterance(2);
    const f = fixture(
      { analyze: async () => analysis() },
      { history: [earlier, current, later] }
    );
    await f.engine.evaluateUtterance(current);
    expect(f.contexts[0]?.recentUtterances.map((u) => u.utteranceId)).toEqual([
      earlier.utteranceId,
    ]);
  });

  test("closing cancels active analysis and prevents late alerts or state writes", async () => {
    const pending = deferred<LiveAnalysis>();
    let signal: AbortSignal | undefined;
    const f = fixture({
      analyze: (_context, _input, abortSignal) => {
        signal = abortSignal;
        return pending.promise;
      },
    });
    f.engine.evaluateUtteranceQueued(utterance(0));
    await until(() => signal !== undefined);
    const idle = f.engine.waitForIdle("live-test");
    f.engine.closeSession("live-test");
    expect(signal?.aborted).toBe(true);
    pending.resolve(analysis());
    await idle;
    expect(f.alerts).toHaveLength(0);
    expect(f.persisted).toHaveLength(0);
  });

  test("closing after publication suppresses delayed enrichment writes", async () => {
    const pending = deferred<Tier2InvokeResult>();
    const f = fixture(
      {
        requiresClassification: true,
        analyze: async () => ({ ...analysis(), classification: null }),
      },
      { enrichment: () => pending.promise }
    );
    f.engine.evaluateUtteranceQueued(utterance(0));
    await until(() => f.alerts.length === 1);
    const idle = f.engine.waitForIdle("live-test");
    f.engine.closeSession("live-test");
    pending.resolve({
      text: JSON.stringify(analysis().classification),
      promptTokens: 10,
      completionTokens: 5,
    });
    await idle;
    expect(f.persisted).toHaveLength(0);
    expect(f.commits).toHaveLength(0);
  });

  test("compact alerts publish before separate detailed extraction completes", async () => {
    const pending = deferred<Tier2InvokeResult>();
    const f = fixture(
      {
        requiresClassification: true,
        analyze: async () => ({ ...analysis(), classification: null }),
      },
      { enrichment: () => pending.promise }
    );
    f.engine.evaluateUtteranceQueued(utterance(0));
    await until(() => f.alerts.length === 1);
    expect(f.persisted).toHaveLength(0);
    pending.resolve({
      text: JSON.stringify(analysis().classification),
      promptTokens: 10,
      completionTokens: 5,
    });
    await f.engine.waitForIdle("live-test");
    expect(f.persisted).toHaveLength(1);
    expect(f.persisted[0]).toMatchObject({
      extractedData: { deadline: "June", amount: 4000 },
    });
  });

  test("a live Tier 2 provider can fail independently of publishing a ready alert", async () => {
    const extraction = Promise.withResolvers<null>();
    const classify = mock(() => Promise.reject(new Error("provider offline")));
    const f = fixture(
      {
        requiresClassification: true,
        analyze: async () => ({ ...analysis(), classification: null }),
      },
      {
        liveTier2Enricher: createLiveTier2Enricher({
          classify,
          extract: async () => ({
            classification: await extraction.promise,
            promptTokens: 10,
            completionTokens: 0,
          }),
        }),
      }
    );
    f.engine.evaluateUtteranceQueued(utterance(0));
    await until(() => f.alerts.length === 1);
    expect(classify).toHaveBeenCalledTimes(1);
    expect(f.tier2Invoke).not.toHaveBeenCalled();
    expect(f.degraded).not.toHaveBeenCalled();
    extraction.resolve(null);
    await f.engine.waitForIdle("live-test");
    expect(f.alerts).toHaveLength(1);
    expect(f.degraded).toHaveBeenCalledTimes(1);
    expect(f.degraded).toHaveBeenCalledWith("live-test");
    expect(
      f.speakerStateTracker.getSpeakerState("live-test", "spk_0")
    ).toMatchObject({ utteranceCount: 1, lastSpoke: utterance(0).timestamp });
    expect(f.commits).toEqual([]);
    expect(f.persisted).toEqual([]);
    expect(getMetricsSnapshot().counters).toMatchObject({
      "pipeline.live_decision_input_tokens_total": 100,
      "pipeline.tier2_gemini_extraction_input_tokens_total": 10,
    });
  });

  test("a failed health notification cannot stall ordered state updates", async () => {
    const f = fixture(
      {
        requiresClassification: true,
        analyze: async () => ({ ...analysis(), classification: null }),
      },
      {
        liveTier2Enricher: {
          enrich: async () => ({ classification: null, usage: [] }),
        },
      }
    );
    f.degraded.mockImplementation(() => {
      throw new Error("Notification transport unavailable");
    });
    f.engine.evaluateUtteranceQueued(utterance(0));
    f.engine.evaluateUtteranceQueued(utterance(1));
    await f.engine.waitForIdle("live-test");
    expect(f.alerts).toHaveLength(2);
    expect(f.degraded).toHaveBeenCalledTimes(2);
    expect(
      f.speakerStateTracker.getSpeakerState("live-test", "spk_0")
    ).toMatchObject({ utteranceCount: 2 });
  }, 1000);

  test("records completed enrichment usage when session close cancels the other provider", async () => {
    const f = fixture(
      {
        requiresClassification: true,
        analyze: async () => ({
          ...analysis(),
          classification: null,
          promptTokens: 0,
          completionTokens: 0,
        }),
      },
      {
        liveTier2Enricher: createLiveTier2Enricher({
          classify: () => new Promise<never>(() => undefined),
          extract: async () => ({
            classification: analysis().classification,
            promptTokens: 10,
            completionTokens: 5,
          }),
        }),
      }
    );
    f.engine.evaluateUtteranceQueued(utterance(0));
    await until(
      () =>
        getMetricsSnapshot().histograms["pipeline.tier2_gemini_extraction_ms"]
          ?.count === 1
    );
    const idle = f.engine.waitForIdle("live-test");
    f.engine.closeSession("live-test");
    await idle;
    await until(
      () =>
        getMetricsSnapshot().counters[
          "pipeline.tier2_gemini_extraction_input_tokens_total"
        ] === 10
    );
    expect(await f.costManager.getSessionCost("live-test")).toBeGreaterThan(0);
    expect(f.degraded).not.toHaveBeenCalled();
    expect(f.commits).toEqual([]);
    expect(f.persisted).toEqual([]);
    expect(f.speakerStateTracker.getAllStates("live-test")).toEqual([]);
  });

  test("hard cost cap prevents analysis; low-confidence alerts remain suppressed", async () => {
    const invoke = mock(async () => analysis());
    const f = fixture({ analyze: invoke });
    f.costManager._seedCost("live-test", 2.01);
    await f.engine.evaluateUtterance(utterance(0));
    expect(invoke).not.toHaveBeenCalled();
    const requests = () =>
      getMetricsSnapshot().counters["pipeline.live_decision_requests_total"] ??
      0;
    expect(requests()).toBe(0);
    f.costManager._seedCost("live-test", 0);
    const low = analysis();
    if (low.response) {
      low.response.confidence = 0.1;
    }
    invoke.mockImplementation(async () => low);
    await f.engine.evaluateUtterance(utterance(1));
    expect(requests()).toBe(1);
    expect(f.alerts).toHaveLength(0);
  });
});

describe("contradiction evidence prefilter", () => {
  test("a repeated promise after a correction needs a fresh decision, while an immediate echo does not", () => {
    const filter = new PreFilter();
    const guarantee = "We guarantee delivery by Thursday.";
    const correction = "I retract the delivery guarantee.";
    for (const [i, text] of [
      guarantee,
      correction,
      guarantee,
      correction,
    ].entries()) {
      expect(filter.evaluate(utterance(i, text)).dropped).toBe(false);
      const echo = { ...utterance(i + 10, text), startOffset: i };
      expect(filter.evaluate(echo).reason).toBe("near_duplicate");
      expect(filter.evaluate(utterance(i + 10, text)).dropped).toBe(false);
    }
  });

  test("signed figures and questions have different force, and a different verified person can repeat a phrase", () => {
    const filter = new PreFilter();
    for (const [i, text] of [
      "We guarantee delivery?",
      "We guarantee delivery.",
      "The adjustment is -5%",
      "The adjustment is 5%",
    ].entries()) {
      expect(filter.evaluate(utterance(i, text)).dropped).toBe(false);
    }
    const peer = utterance(6, "The adjustment is 5%");
    peer.speaker = { ...peer.speaker, userId: "another-account" };
    expect(filter.evaluate(peer).dropped).toBe(false);
  });

  test("preserves short corrections, Hindi and substantive acknowledgments", () => {
    const filter = new PreFilter();
    for (const [index, text] of [
      "not included",
      "$4000",
      "नहीं होगा",
      "okay but no",
      "no",
    ].entries()) {
      expect(filter.evaluate(utterance(index, text)).dropped).toBe(false);
    }
    expect(filter.evaluate(utterance(5, "okay")).dropped).toBe(true);
  });

  test("does not deduplicate changes in price, currency, decimal or negation", () => {
    const filter = new PreFilter();
    for (const [index, text] of [
      "The price is $4000",
      "The price is $8000",
      "The price is €8000",
      "Our rate is 1.5",
      "Our rate is 15",
      "We can deliver the migration",
      "We cannot deliver the migration",
    ].entries()) {
      expect(filter.evaluate(utterance(index, text)).dropped).toBe(false);
    }
    expect(filter.evaluate(utterance(8, "The price is $4000")).dropped).toBe(
      false
    );
  });
});

test("live decisions proceed when optional retrieval embeddings stall", async () => {
  const f = fixture({ analyze: async () => analysis() });
  const turn = utterance(0);
  turn.embedding = undefined;
  turn.embeddingPromise = deferred<number[]>().promise;
  await f.engine.evaluateUtterance(turn);
  expect(f.alerts).toHaveLength(1);
  expect(f.persisted[0]).toMatchObject({ statement: turn.text, embedding: [] });
  f.engine.closeAll();
}, 1000);

test("a personal decision cannot name another user or fall back to shared", async () => {
  const f = fixture({
    analyze: () => {
      const result = analysis();
      if (result.response) {
        result.response.targetUserId = "other";
      }
      return Promise.resolve(result);
    },
  });
  await f.engine.evaluateUtterance(utterance(0));
  const missing = utterance(1);
  missing.speaker.userId = undefined;
  await f.engine.evaluateUtterance(missing);
  expect(f.alerts).toHaveLength(0);
  f.engine.closeAll();
});

test("pricing admits equivalent forms and lexical matching respects word boundaries", () => {
  const detector = new Tier1StructuralDetector();
  detector.seedContext("live-test", {
    version: 1,
    clientId: "client",
    meetingId: "meeting",
    orgId: "org",
    sessionId: "live-test",
    loadedAt: 1,
    activePolicyGuardrails: [],
    calendarAgendaItems: [],
    knownConstraints: [],
    openDecisions: [],
    priorCommitments: [],
    clientNameList: ["Ann"],
    keywordBlocklists: ["गोपनीय"],
  });
  for (const text of ["15% off", "15 dollars off", "$15 off"]) {
    expect(detector.detect(utterance(1, text)).pricingHit).toBe(true);
  }
  expect(detector.detect(utterance(2, "Annual fee")).blocklistHit).toBe(false);
  expect(detector.detect(utterance(3, "यह गोपनीय है")).blocklistHit).toBe(true);
});

test("short acknowledgements inform engagement without invoking Muse", async () => {
  const analyze = mock(async () => analysis());
  const f = fixture({ grouped: true, analyze });
  const speaker = {
    ...utterance(0).speaker,
    type: "EXTERNAL" as const,
    userId: undefined,
    isCurrentUser: false,
  };
  for (const [i, text] of [
    "We reviewed the proposal this morning.",
    "Okay.",
    "Sure.",
    "Yeah.",
    "Right.",
  ].entries()) {
    f.engine.evaluateUtteranceQueued({ ...utterance(i, text), speaker });
    await f.engine.waitForIdle("live-test");
  }
  expect(analyze).toHaveBeenCalledTimes(1);
  expect(f.alerts.map((item) => item.category)).toContain(
    "client_disengagement"
  );
  f.engine.closeAll();
});
