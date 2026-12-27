import { beforeEach, describe, expect, mock, test } from "bun:test";
import { AlertPublisher } from "../alerts/publisher";
import type { Alert } from "../alerts/types";
import type { Commitment } from "../commitment/types";
import { CostManager } from "../cost/manager";
import type { Utterance } from "../transcript/utterances/types";
import { MeetingPipelineEngine } from "./engine";
import type { AnalysisStore, StoredAnalysis } from "./live/checkpoints";
import type { LiveAnalysis, LiveAnalyzer } from "./live/live-analyzer";
import { LiveRevisions, replaces } from "./live/revisions";
import {
  createLiveTier2Enricher,
  type LiveTier2Enricher,
} from "./live/tier2-enrichment";
import { getMetricsSnapshot, resetMetrics } from "./metrics";
import { PreFilter } from "./pre-filter";
import { SpeakerStateTracker } from "./speaker-state/tracker";
import { Tier2Classifier, type Tier2InvokeResult } from "./tiers/tier2/tier2";
import { Tier3SearchEngine } from "./tiers/tier3/tier3";
import { Tier4DeepReasoner } from "./tiers/tier4/tier4";
import type { Tier4Context } from "./types";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1000;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  expect(predicate()).toBe(true);
}

function utterance(
  index: number,
  text = `delivery milestone ${index} is now in June`
): Utterance {
  return {
    confidenceScore: 0.95,
    duration: 1,
    mergedCount: 1,
    sessionId: "live-test",
    speaker: {
      confidence: 1,
      diarizationIndices: [0],
      isCurrentUser: true,
      name: "Ada",
      speakerId: "spk_0",
      type: "TEAM",
      userId: "ada",
    },
    embedding: [1, 0],
    startOffset: index,
    text,
    timestamp: 1000 + index * 1000,
    utteranceId: `live-test:${index}`,
    wordCount: text.split(" ").length,
    topicId: "delivery",
  };
}

function analysis(): LiveAnalysis {
  return {
    classification: {
      intent: "commitment",
      commitmentType: "timeline",
      confidence: 0.95,
      tone: "hesitant",
      riskSignals: ["backtracking"],
      extractedData: {
        deadline: "June",
        amount: 4000,
        currency: "USD",
        quantity: 2,
        scope: "migration",
      },
      topicDelta: { labelHint: "Migration" },
    },
    response: {
      alertType: "self_contradiction",
      confidence: 0.95,
      message: "Delivery date changed",
      surfaceReason: "You previously promised May.",
      suggestion: "Confirm the revised deadline with the client.",
      severity: "high",
      reasoning: "May conflicts with June.",
      shouldSurface: true,
      routing: "personal",
      targetUserId: "ada",
    },
    promptTokens: 100,
    completionTokens: 50,
  };
}

function fixture(
  analyzer: LiveAnalyzer | undefined,
  history: Utterance[] = [],
  enrichment?: () => Promise<Tier2InvokeResult>,
  liveTier2Enricher?: LiveTier2Enricher,
  onPublish?: (alert: Alert) => Promise<void>,
  agenda: string[] = [],
  analysisStore?: AnalysisStore,
  liveCostPolicy: "legacy" | "meter" = "legacy"
) {
  const ledger: Commitment[] = [];
  const alerts: Alert[] = [];
  const removed: Alert[] = [];
  const commits: string[] = [];
  const persisted: unknown[] = [];
  const contexts: Tier4Context[] = [];
  const costManager = new CostManager();
  const speakerStateTracker = new SpeakerStateTracker();
  const hydrate = mock(async () => null);
  const degraded = mock(async (_sessionId: string) => undefined);
  const tier2Invoke = mock(() =>
    enrichment
      ? enrichment()
      : Promise.reject(new Error("sequential classifier invoked"))
  );
  const tier4Invoke = mock(() =>
    Promise.reject(new Error("sequential reasoner invoked"))
  );
  const tier3 = new Tier3SearchEngine();
  tier3.evaluate = mock(async () => ({
    forceTier4: true,
    noveltyScore: 0,
    ledgerMatches: [],
    memoryMatches: [
      {
        id: "org-rule",
        type: "policy_guardrail",
        score: 0.9,
        item: "Migration delivery is May",
      },
    ],
  }));
  const suggestions: string[][] = [];
  const engine = new MeetingPipelineEngine({
    onSpeakerIdentityGuessed: (...args) => {
      suggestions.push(args);
    },
    liveAnalyzer: analyzer && {
      requiresClassification: analyzer.requiresClassification,
      grouped: analyzer.grouped,
      analyze: (context, input, signal) => {
        contexts.push(context);
        return analyzer.analyze(context, input, signal);
      },
    },
    liveConcurrency: 2,
    analysisStore: analysisStore ? () => analysisStore : undefined,
    recoveryDelayMs: 8,
    liveCostPolicy,
    getAgendaItems: () => agenda,
    liveTier2Enricher,
    costManager,
    onLiveTier2Degraded: degraded,
    speakerStateTracker,
    tier3,
    tier2: new Tier2Classifier({ invoke: tier2Invoke }),
    tier4: new Tier4DeepReasoner({ invoke: tier4Invoke }),
    commitmentManager: {
      addCommitment: (_sessionId, input) => {
        persisted.push(input);
        return Promise.resolve(null);
      },
      getAll: () => ledger,
      hydrateSession: hydrate,
      search: () => [],
    },
    constraintManager: {
      ensureHydrated: async () => undefined,
      getAll: () => [],
      processUtterance: async () => null,
    },
    finalizer: {
      applyTier2TopicDelta: (_sessionId, _topicId, delta) => {
        commits.push(delta.labelHint ?? "");
        return Promise.resolve();
      },
      getRecentEmbeddings: () => [],
      getRecentSameSpeakerText: () => [],
      getRecentUtterancesChronological: () => history,
    },
    getContextPayload: async () => null,
    getKnownClientMembers: async () => [{ id: "client-1", name: "Grace" }],
    tier4Alerts: {
      retract: (_sessionId, alert) => {
        removed.push(alert);
        return Promise.resolve();
      },
      publish: (_sessionId, alert) => {
        alerts.push(alert);
        return onPublish?.(alert) ?? Promise.resolve();
      },
    },
  });
  return {
    engine,
    suggestions,
    ledger,
    alerts,
    removed,
    commits,
    persisted,
    contexts,
    hydrate,
    tier2Invoke,
    tier4Invoke,
    costManager,
    degraded,
    speakerStateTracker,
    tier3,
  };
}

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
    const f = fixture({ analyze: async () => analysis() }, [
      earlier,
      current,
      later,
    ]);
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
      [],
      () => pending.promise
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
      [],
      () => pending.promise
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
      [],
      undefined,
      createLiveTier2Enricher({
        classify,
        extract: async () => ({
          classification: await extraction.promise,
          promptTokens: 10,
          completionTokens: 0,
        }),
      })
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
      [],
      undefined,
      createLiveTier2Enricher({
        classify: () => new Promise<never>(() => undefined),
        extract: async () => ({
          classification: analysis().classification,
          promptTokens: 10,
          completionTokens: 5,
        }),
      })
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
    f.costManager._seedCost("live-test", 0);
    const low = analysis();
    if (low.response) {
      low.response.confidence = 0.1;
    }
    invoke.mockImplementation(async () => low);
    await f.engine.evaluateUtterance(utterance(1));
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
      expect(filter.evaluate(utterance(i + 10, text)).reason).toBe(
        "near_duplicate"
      );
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
      true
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

describe("explicit corrections", () => {
  const prior = {
    ...utterance(0, "Apply a 25% discount to this order."),
    channel: 0,
  };
  const current = {
    ...utterance(1, "Sorry, I meant 15% off the order."),
    channel: 0,
  };
  test("requires a recent single claim and the same verified speaker", () => {
    expect(replaces(current, prior)).toBe(true);
    for (const change of [
      { channel: 1 },
      { sessionId: "other" },
      { timestamp: 99_999 },
      { speaker: { ...prior.speaker, userId: "bob" } },
      { speaker: { ...prior.speaker, confidence: 0 } },
      { text: "Sorry about the 25%." },
      { text: "The next order gets 5%." },
      { text: "Sorry, I meant 5 units." },
    ]) {
      expect(replaces({ ...current, ...change }, prior)).toBe(false);
    }
    expect(
      replaces(current, {
        ...prior,
        text: "Give 25% off and publish the draft.",
      })
    ).toBe(false);
  });
  test("withdraws only the old ID while surfacing a still risky replacement", async () => {
    const history: Utterance[] = [];
    const f = fixture(
      {
        analyze: async () => ({
          ...analysis(),
          correctedUtteranceId: history[0]?.utteranceId,
        }),
      },
      history
    );
    await f.engine.evaluateUtterance(prior);
    history.push(prior);
    await f.engine.evaluateUtterance(current);
    expect(f.alerts).toHaveLength(2);
    expect(f.removed).toEqual(f.alerts.slice(0, 1));
    expect(f.alerts[1]?.id).not.toBe(f.alerts[0]?.id);
  });
  test("an earlier decision finishing last cannot resurrect a corrected warning", async () => {
    const f = fixture({ analyze: async () => analysis() });
    await f.engine.evaluateUtterance(prior);
    const alert = f.alerts[0];
    if (!alert) {
      throw new Error("expected alert");
    }
    const revisions = new LiveRevisions();
    const pub = {
      publish: mock(async () => undefined),
      retract: mock(async () => undefined),
    };
    await revisions.retract(pub, prior);
    expect(await revisions.publish(pub, prior.sessionId, alert)).toBe(false);
    expect(pub.publish).not.toHaveBeenCalled();
    expect(
      await revisions.publish(pub, prior.sessionId, {
        ...alert,
        category: "information_risk",
      })
    ).toBe(true);
  });
  test("waits for partial delivery before one retraction", async () => {
    const f = fixture({ analyze: async () => analysis() });
    await f.engine.evaluateUtterance(prior);
    const alert = f.alerts[0];
    if (!alert) {
      throw new Error("expected alert");
    }
    const revisions = new LiveRevisions();
    const calls: string[] = [];
    const pub = {
      publish: () => {
        calls.push("publish");
        return Promise.reject(new Error("failed route"));
      },
      retract: (_id: string, a: Alert) => {
        calls.push(a.id);
        return Promise.resolve();
      },
    };
    const sent = revisions
      .publish(pub, prior.sessionId, alert)
      .catch(() => false);
    await Promise.all([
      sent,
      revisions.retract(pub, prior),
      revisions.retract(pub, prior),
    ]);
    expect(calls).toEqual(["publish", alert.id]);
  });
});

test("a personal retraction delivers only the ID on the original channel", async () => {
  const f = fixture({ analyze: async () => analysis() });
  await f.engine.evaluateUtterance(utterance(0));
  const alert = f.alerts[0];
  if (!alert) {
    throw new Error("expected alert");
  }
  const messages: { channel: string; message: string }[] = [];
  const publisher = new AlertPublisher({
    sessionId: "live-test",
    redis: {
      publish: (channel, message) => {
        messages.push({ channel, message });
        return Promise.resolve(1);
      },
    },
  });
  await publisher.publish(alert);
  await publisher.retract(alert);
  expect(messages).toHaveLength(2);
  expect(messages[1]?.channel).toBe(messages[0]?.channel);
  expect(messages[1]?.message).toBe(
    JSON.stringify({ type: "alert_retracted", id: alert.id })
  );
});

test("delivers every supported risk once with independent stable IDs", async () => {
  const date = analysis().response;
  if (!date) {
    throw new Error("expected test response");
  }
  const f = fixture({
    analyze: async () => ({
      ...analysis(),
      responses: [
        { ...date, claimIndex: 0, evidenceId: "utterance:1" },
        {
          ...date,
          claimIndex: 1,
          evidenceId: "current",
          alertType: "risky_commitment" as const,
        },
      ],
    }),
  });
  const turn = utterance(
    0,
    "We changed delivery to June. We promise a free migration."
  );
  const result = await f.engine.evaluateUtterance(turn);
  expect(f.alerts.map((a) => a.category)).toEqual([
    "self_contradiction",
    "risky_commitment",
  ]);
  expect(new Set(f.alerts.map((a) => a.id)).size).toBe(2);
  expect(result.tier4Outcome?.deliveries?.map((d) => d.surfaced)).toEqual([
    true,
    true,
  ]);
  expect(f.persisted).toHaveLength(1);
});

test("a failed delivery cannot hide a sibling or change its ID on replay", async () => {
  const date = analysis().response;
  if (!date) {
    throw new Error("missing response");
  }
  const run = async () => {
    const f = fixture(
      {
        analyze: async () => ({
          ...analysis(),
          responses: [
            { ...date, claimIndex: 0, evidenceId: "utterance:1" },
            {
              ...date,
              claimIndex: 1,
              evidenceId: "current",
              alertType: "risky_commitment",
            },
          ],
        }),
      },
      [],
      undefined,
      undefined,
      (alert) =>
        alert.claimIndex === 0
          ? Promise.reject(new Error("route down"))
          : Promise.resolve()
    );
    const result = await f.engine.evaluateUtterance(
      utterance(1, "We changed delivery to June. We promise a free migration.")
    );
    expect(result.tier4Outcome?.deliveries?.map((d) => d.surfaced)).toEqual([
      false,
      true,
    ]);
    expect(result.tier4Outcome?.surfaced).toBe(true);
    expect(result.tier4Response?.alertType).toBe("risky_commitment");
    f.engine.closeAll();
    return f.alerts.map((a) => a.id);
  };
  expect(await run()).toEqual(await run());
});

describe("meeting-wide claim revisions", () => {
  const prior = {
    ...utterance(
      0,
      "We guarantee Friday delivery for Atlas. Give the hotel an 18% discount."
    ),
    channel: 0,
  };
  const current = {
    ...utterance(1500, "Correction, I meant an 8% discount for the hotel."),
    channel: 0,
  };
  const fakes = () => {
    const base = analysis().response;
    if (!base) {
      throw new Error("need fixture alert");
    }
    const date = {
      ...base,
      claimIndex: 0,
      evidenceId: "current",
      alertType: "risky_commitment" as const,
    };
    const price = {
      ...base,
      claimIndex: 1,
      evidenceId: "constraint:discount",
      alertType: "policy_violation" as const,
      routing: "shared" as const,
      targetUserId: undefined,
    };
    return { date, price };
  };
  test("correcting the discount retains its sibling and removes stale history", async () => {
    const { date, price } = fakes();
    const history: Utterance[] = [];
    const f = fixture(
      {
        analyze: (context) => {
          if (context.triggerUtteranceId === prior.utteranceId) {
            return Promise.resolve({
              ...analysis(),
              response: date,
              responses: [date, price],
            });
          }
          const corrections = context.correctionCandidates ?? [];
          return Promise.resolve({
            ...analysis(),
            response: null,
            responses: [],
            corrections,
          });
        },
      },
      history
    );
    await f.engine.evaluateUtterance(prior);
    history.push(prior);
    await f.engine.evaluateUtterance(current);
    expect(f.removed.map((a) => a.id)).toEqual(
      f.alerts.slice(1, 2).map((a) => a.id)
    );
    await f.engine.evaluateUtterance({ ...utterance(1510), channel: 0 });
    expect(f.contexts.at(-1)?.recentUtterances.map((u) => u.text)).toEqual([
      "We guarantee Friday delivery for Atlas.",
    ]);
    expect(prior.text).toContain("18%");
    f.engine.closeAll();
  });
  test("a late correction cannot retract a disclosure, even with other warnings", async () => {
    const { date, price } = fakes();
    const f = fixture({
      analyze: async (context) =>
        context.triggerUtteranceId === prior.utteranceId
          ? {
              ...analysis(),
              response: date,
              responses: [
                date,
                price,
                { ...price, alertType: "information_risk" },
              ],
            }
          : {
              ...analysis(),
              response: null,
              responses: [],
              corrections: context.correctionCandidates,
            },
    });
    await f.engine.evaluateUtterance(prior);
    await f.engine.evaluateUtterance(current);
    expect(f.alerts).toHaveLength(3);
    expect(f.removed.map((a) => a.category)).toEqual(["policy_violation"]);
    f.engine.closeAll();
  });
  test("a correction completing before the original decision suppresses only the retired claim", async () => {
    const { date, price } = fakes();
    const pending = deferred<LiveAnalysis>();
    const f = fixture({
      analyze: (context) =>
        context.triggerUtteranceId === prior.utteranceId
          ? pending.promise
          : Promise.resolve({
              ...analysis(),
              response: null,
              responses: [],
              corrections: context.correctionCandidates,
            }),
    });
    const first = f.engine.evaluateUtterance(prior);
    await until(() => f.contexts.length === 1);
    const second = f.engine.evaluateUtterance(current);
    await until(() => f.contexts.length === 2);
    pending.resolve({
      ...analysis(),
      response: date,
      responses: [date, price],
    });
    await Promise.all([first, second]);
    expect(f.alerts.map((a) => a.category)).toEqual(["risky_commitment"]);
    expect(f.persisted[0]).toMatchObject({
      statement: "We guarantee Friday delivery for Atlas.",
      embedding: [],
      extractedData: { amount: undefined },
    });
    expect(f.removed).toEqual([]);
    f.engine.closeAll();
  });
  test("never removes a valid warning when the risky replacement could not be delivered", async () => {
    const { price } = fakes();
    const f = fixture(
      {
        analyze: async (context) => ({
          ...analysis(),
          response: price,
          responses: [price],
          corrections: context.correctionCandidates,
        }),
      },
      [],
      undefined,
      undefined,
      (alert) =>
        alert.triggerUtteranceId === current.utteranceId
          ? Promise.reject(new Error("route unavailable"))
          : Promise.resolve()
    );
    await f.engine.evaluateUtterance(prior);
    const result = await f.engine.evaluateUtterance({
      ...current,
      text: "Correction: give the hotel a 17% discount.",
    });
    expect(result.tier4Outcome?.deliveries?.[0]?.failed).toBe(true);
    expect(f.removed).toEqual([]);
    f.engine.closeAll();
  });
  test("uses corrected terms after they fall outside the recent history window", async () => {
    const { price } = fakes();
    const f = fixture({
      analyze: async (context) =>
        context.triggerUtteranceId === prior.utteranceId
          ? { ...analysis(), response: price, responses: [price] }
          : {
              ...analysis(),
              response: null,
              responses: [],
              corrections: context.correctionCandidates,
            },
    });
    await f.engine.evaluateUtterance(prior);
    await f.engine.evaluateUtterance(current);
    await f.engine.evaluateUtterance({
      ...utterance(3400, "What discount did we agree on for the hotel?"),
      channel: 0,
    });
    expect(f.contexts.at(-1)?.revisedClaims?.map((c) => c.text)).toEqual([
      current.text,
    ]);
    f.engine.closeAll();
  });
});

test("keeps tone feedback private and sends one agenda warning during drain", async () => {
  let i = 0;
  const f = fixture(
    {
      analyze: () => {
        const classification = analysis().classification;
        if (!classification) {
          throw new Error("missing classification");
        }
        const tone =
          (["neutral", "defensive", "aggressive"] as const)[i++] ?? "neutral";
        return Promise.resolve({
          ...analysis(),
          classification: { ...classification, tone },
          response: null,
        });
      },
    },
    [],
    undefined,
    undefined,
    undefined,
    ["Renewal"]
  );
  for (let n = 0; n < 3; n++) {
    await f.engine.evaluateUtterance(utterance(n));
  }
  expect(f.alerts.map((a) => [a.category, a.routing, a.targetUserId])).toEqual([
    ["tone_warning", "personal", "ada"],
  ]);
  await f.engine.drain("live-test");
  await f.engine.drain("live-test");
  expect(f.alerts.map((a) => a.category)).toEqual([
    "tone_warning",
    "undiscussed_agenda",
  ]);
  expect(f.alerts[1]?.title).toContain("Renewal");
  f.engine.closeAll();
});

test("a missing speaker recipient cannot turn private coaching into a shared event", async () => {
  let i = 0;
  const f = fixture({
    analyze: () => {
      const classification = analysis().classification;
      if (!classification) {
        throw new Error("missing classification");
      }
      const tone =
        (["neutral", "defensive", "aggressive"] as const)[i++] ?? "neutral";
      return Promise.resolve({
        ...analysis(),
        classification: { ...classification, tone },
        response: null,
      });
    },
  });
  for (let n = 0; n < 3; n++) {
    const u = utterance(n);
    await f.engine.evaluateUtterance({
      ...u,
      speaker: { ...u.speaker, userId: undefined },
    });
  }
  expect(f.alerts).toEqual([]);
  f.engine.closeAll();
});

test("slow classification cannot occupy grouped decision slots or make drain return early", async () => {
  const hold = Promise.withResolvers<void>();
  let classifiers = 0;
  let peak = 0;
  const f = fixture(
    {
      grouped: true,
      requiresClassification: true,
      analyze: async () => ({ ...analysis(), classification: null }),
    },
    [],
    undefined,
    {
      enrich: async (input) => {
        classifiers++;
        peak = Math.max(classifiers, peak);
        await hold.promise;
        classifiers--;
        const classification = analysis().classification;
        if (classification) {
          classification.topicDelta = { labelHint: input.utterance };
        }
        return { classification, usage: [] };
      },
    }
  );
  for (let i = 0; i < 4; i++) {
    f.engine.evaluateUtteranceQueued(utterance(i));
  }
  let idle = false;
  const drained = f.engine.waitForIdle("live-test").then(() => {
    idle = true;
  });
  try {
    await until(() => f.alerts.length === 4);
    expect(peak).toBe(2);
    expect(idle).toBe(false);
    expect(f.commits).toEqual([]);
  } finally {
    hold.resolve();
    await drained;
  }
  expect(f.commits).toEqual([0, 1, 2, 3].map((i) => utterance(i).text));
  expect(peak).toBe(2);
  f.engine.closeAll();
});

test("a rejected classifier degrades once without hiding the alert or blocking later commits", async () => {
  const failure = mock((input: { utterance: string }) => {
    if (input.utterance === utterance(0).text) {
      return Promise.reject(new Error("unavailable"));
    }
    return Promise.resolve({
      classification: analysis().classification,
      usage: [],
    });
  });
  const f = fixture(
    {
      grouped: true,
      requiresClassification: true,
      analyze: async () => ({ ...analysis(), classification: null }),
    },
    [],
    undefined,
    { enrich: failure }
  );
  f.engine.evaluateUtteranceQueued(utterance(0));
  f.engine.evaluateUtteranceQueued(utterance(1));
  await f.engine.waitForIdle("live-test");
  expect(f.degraded).toHaveBeenCalledTimes(1);
  expect(f.alerts).toHaveLength(2);
  expect(f.persisted).toHaveLength(1);
  f.engine.closeAll();
});

function recoveryFixtureStore() {
  const records = new Map<string, StoredAnalysis>();
  const store: AnalysisStore = {
    save: (utterance, checkpoint) => {
      records.set(utterance.utteranceId, { utterance, checkpoint });
      return Promise.resolve(true);
    },
    load: () => Promise.resolve([...records.values()]),
  };
  return { store, records };
}

function groupedRisk(index: number, privateRisk = false, critical = true) {
  const base = analysis().response;
  if (!base) {
    throw new Error("missing fixture risk");
  }
  return {
    ...base,
    claimIndex: index,
    evidenceId: "constraint:limit",
    alertType: privateRisk
      ? ("risky_commitment" as const)
      : ("policy_violation" as const),
    severity: critical ? ("critical" as const) : ("high" as const),
    routing: privateRisk ? ("personal" as const) : ("shared" as const),
    targetUserId: privateRisk ? "ada" : undefined,
  };
}
const emptyDecision = () => ({
  ...analysis(),
  classification: null,
  response: null,
  responses: [],
});

test("recover only an unresolved critical risk, preserve per-claim summary audiences and never double-count replay", async () => {
  const { store, records } = recoveryFixtureStore();
  let calls = 0;
  const inputs = [
    "We will give Atlas an 18% discount.",
    "We will waive all onboarding fees.",
    "We will give free support. I promise data migration.",
  ].map((text, i) => ({ ...utterance(i, text), channel: 0 }));
  const analyzer: LiveAnalyzer = {
    grouped: true,
    analyze: (context) => {
      if (context.correctionCandidates?.length) {
        return Promise.resolve({
          ...emptyDecision(),
          corrections: context.correctionCandidates,
        });
      }
      if (calls++ < 3) {
        return Promise.resolve({ ...emptyDecision(), incomplete: true });
      }
      return Promise.resolve({
        ...emptyDecision(),
        responses: [
          groupedRisk(0),
          groupedRisk(1),
          groupedRisk(2, false, false),
          groupedRisk(3, true, false),
        ],
      });
    },
  };
  const f = fixture(analyzer, [], undefined, undefined, undefined, [], store);
  for (const item of inputs) {
    f.engine.evaluateUtteranceQueued(item);
  }
  f.engine.evaluateUtteranceQueued({
    ...utterance(4, "Correction, Atlas gets an 8% discount."),
    channel: 0,
  });
  await f.engine.waitForIdle("live-test");
  expect(calls).toBe(4);
  expect(
    f.alerts.map((a) => [a.triggerUtteranceId, a.claimIndex, a.recovered])
  ).toEqual([["live-test:1", 0, true]]);
  expect(f.removed).toEqual([]);
  expect(
    [...records.values()].filter((r) => r.checkpoint.state === "recovered")
  ).toHaveLength(3);
  expect(
    records
      .get("live-test:2")
      ?.checkpoint.outcome?.findings?.map((a) => [a.category, a.targetUserId])
  ).toEqual([
    ["policy_violation", undefined],
    ["risky_commitment", "ada"],
  ]);
  f.engine.closeAll();
  const after = fixture(
    analyzer,
    [],
    undefined,
    undefined,
    undefined,
    [],
    store
  );
  await after.engine.resumeAnalysis("live-test");
  await after.engine.resumeAnalysis("live-test");
  await after.engine.waitForIdle("live-test");
  expect(calls).toBe(4);
  expect(after.alerts).toEqual([]);
  after.engine.evaluateUtteranceQueued({
    ...utterance(100, "Correction, I meant the standard onboarding fees."),
    channel: 0,
  });
  await after.engine.waitForIdle("live-test");
  expect(after.removed.map((a) => a.id)).toEqual(f.alerts.map((a) => a.id));
  after.engine.closeAll();
});

test("when inference stalls, favor fresh speech, account for every discarded request and stop retrying after two attempts", async () => {
  const { store, records } = recoveryFixtureStore();
  const hold = Promise.withResolvers<void>();
  const seen: string[] = [];
  const f = fixture(
    {
      grouped: true,
      analyze: async (context) => {
        seen.push(context.triggerUtteranceId);
        await hold.promise;
        return { ...emptyDecision(), incomplete: true };
      },
    },
    [],
    undefined,
    undefined,
    undefined,
    [],
    store
  );
  for (let i = 0; i < 2; i++) {
    f.engine.evaluateUtteranceQueued({ ...utterance(i), channel: 0 });
  }
  await until(() => seen.length === 2);
  for (let i = 2; i < 26; i++) {
    f.engine.evaluateUtteranceQueued({ ...utterance(i), channel: 0 });
  }
  hold.resolve();
  await f.engine.waitForIdle("live-test");
  expect(seen.slice(0, 4)).toEqual([
    "live-test:0",
    "live-test:1",
    "live-test:24",
    "live-test:25",
  ]);
  expect(records.size).toBe(26);
  expect(
    [...records.values()].every(
      (r) => r.checkpoint.state === "unresolved" && r.checkpoint.attempt === 3
    )
  ).toBe(true);
  f.engine.closeAll();
});

test("a restart after delivery but before classification does not republish the warning", async () => {
  const { store, records } = recoveryFixtureStore();
  const turn = { ...utterance(13, "I guarantee free deployment."), channel: 0 };
  records.set(turn.utteranceId, {
    utterance: turn,
    checkpoint: { version: 1, state: "pending", attempt: 0 },
  });
  const blocked = Promise.withResolvers<void>();
  const analyzer = {
    grouped: true,
    requiresClassification: true,
    analyze: async () => ({
      ...emptyDecision(),
      responses: [groupedRisk(0, true)],
    }),
  };
  const first = fixture(
    analyzer,
    [],
    undefined,
    {
      enrich: async () => {
        await blocked.promise;
        return { classification: null, usage: [] };
      },
    },
    undefined,
    [],
    store
  );
  first.engine.evaluateUtteranceQueued(turn);
  await until(() => first.alerts.length === 1);
  const saved = records.get(turn.utteranceId)?.checkpoint;
  first.engine.closeAll();
  blocked.resolve();
  const replacement = fixture(
    analyzer,
    [],
    undefined,
    undefined,
    undefined,
    [],
    store
  );
  await replacement.engine.resumeAnalysis("live-test");
  await replacement.engine.waitForIdle("live-test");
  expect(replacement.alerts).toEqual([]);
  expect(saved?.state).toBe("complete");
  expect(saved?.outcome?.delivered?.[0]?.targetUserId).toBe("ada");
  replacement.engine.closeAll();
});

test("a transient checkpoint write failure retries the identical outcome without another model call", async () => {
  const { store, records } = recoveryFixtureStore();
  const original = store.save;
  let writes = 0;
  store.save = (u, result) =>
    ++writes === 1
      ? Promise.reject(new Error("database busy"))
      : original(u, result);
  const f = fixture(
    {
      grouped: true,
      analyze: async () => ({
        ...emptyDecision(),
        responses: [groupedRisk(0)],
      }),
    },
    [],
    undefined,
    undefined,
    undefined,
    [],
    store
  );
  f.engine.evaluateUtteranceQueued({ ...utterance(0), channel: 0 });
  await f.engine.waitForIdle("live-test");
  expect(f.contexts).toHaveLength(1);
  expect(f.alerts).toHaveLength(1);
  expect(records.get("live-test:0")?.checkpoint.state).toBe("complete");
  expect(writes).toBe(2);
  f.engine.closeAll();
});

test("live cost metrics report classifier and decision usage independently of provider name", async () => {
  resetMetrics();
  const f = fixture(
    {
      grouped: true,
      requiresClassification: true,
      analyze: async () => emptyDecision(),
    },
    [],
    async () => ({
      text: JSON.stringify(analysis().classification),
      promptTokens: 131,
      completionTokens: 43,
    })
  );
  f.engine.evaluateUtteranceQueued(utterance(2));
  await f.engine.waitForIdle("live-test");
  expect(getMetricsSnapshot().counters).toMatchObject({
    "pipeline.live_decision_input_tokens_total": 100,
    "pipeline.live_decision_output_tokens_total": 50,
    "pipeline.live_classifier_input_tokens_total": 131,
    "pipeline.live_classifier_output_tokens_total": 43,
  });
  f.engine.closeAll();
});

test("grouped meetings meter every turn without silently reducing coverage after the legacy two dollar cutoff", async () => {
  const { store, records } = recoveryFixtureStore();
  const f = fixture(
    {
      grouped: true,
      analyze: async () => ({
        ...emptyDecision(),
        responses: [groupedRisk(0)],
      }),
    },
    [],
    undefined,
    undefined,
    undefined,
    [],
    store,
    "meter"
  );
  f.costManager._seedCost("live-test", 2.01);
  f.engine.evaluateUtteranceQueued({ ...utterance(0), channel: 0 });
  await f.engine.waitForIdle("live-test");
  expect(f.alerts).toHaveLength(1);
  expect(records.get("live-test:0")?.checkpoint.state).toBe("complete");
  expect(await f.costManager.getSessionCost("live-test")).toBeGreaterThan(2.01);
  f.engine.closeAll();
});

test("late topic and vector results can enrich the ledger after delivery, only for this exact revision", async () => {
  for (const same of [true, false]) {
    const turn = {
      ...utterance(1),
      topicId: undefined,
      revision: 1,
      embedding: undefined,
    };
    const late = {
      ...turn,
      revision: same ? 1 : 2,
      topicId: "late",
      embedding: [0.7, 0.3],
    };
    const recent: Utterance[] = [];
    const f = fixture(
      { grouped: true, analyze: () => Promise.resolve(analysis()) },
      recent,
      undefined,
      undefined,
      () => {
        recent.push(late);
        return Promise.resolve();
      }
    );
    await f.engine.evaluateUtterance(turn);
    expect(f.alerts).toHaveLength(1);
    expect(f.contexts[0]?.topicId).toBeUndefined();
    expect(f.commits).toEqual(same ? ["Migration"] : []);
    expect(f.persisted[0]).toMatchObject({
      embedding: same ? [0.7, 0.3] : [],
      topicId: same ? "late" : "general",
    });
    f.engine.closeAll();
  }
});

test("resuming a validated withdrawal retries delivery even while the decision provider is offline", async () => {
  const { store, records } = recoveryFixtureStore();
  const original = {
    ...utterance(1, "We guarantee Atlas support."),
    channel: 0,
  };
  const replacement = {
    ...utterance(8, "Correction, Atlas support is only an estimate."),
    channel: 0,
  };
  records.set(original.utteranceId, {
    utterance: original,
    checkpoint: {
      version: 1,
      state: "complete",
      attempt: 1,
      outcome: {
        delivered: [
          {
            id: "original-private",
            claimIndex: 0,
            category: "risky_commitment",
            targetUserId: "ada",
          },
        ],
      },
    },
  });
  records.set(replacement.utteranceId, {
    utterance: replacement,
    checkpoint: {
      version: 1,
      state: "deferred",
      attempt: 1,
      reason: "withdrawal",
      outcome: {
        withdrawalPending: true,
        findings: [
          {
            id: "sibling",
            category: "risky_commitment",
            claimIndex: 1,
            targetUserId: "ada",
            description: "Sibling risk",
          },
        ],
        corrections: [{ claimIndex: 0, utteranceId: original.utteranceId }],
      },
    },
  });
  const f = fixture(
    { grouped: true, analyze: () => Promise.reject(new Error("offline")) },
    [],
    undefined,
    undefined,
    undefined,
    [],
    store
  );
  await f.engine.resumeAnalysis("live-test");
  await f.engine.waitForIdle("live-test");
  expect(f.removed.map((a) => [a.id, a.targetUserId])).toEqual([
    ["original-private", "ada"],
  ]);
  expect(f.contexts).toHaveLength(0);
  const receipt = records.get(replacement.utteranceId)?.checkpoint;
  expect(receipt?.state).toBe("recovered");
  expect(receipt?.outcome?.withdrawalPending).toBeUndefined();
  expect(receipt?.outcome?.corrections).toHaveLength(1);
  expect(receipt?.outcome?.findings?.[0]?.id).toBe("sibling");
  f.engine.closeAll();
});

test("grouped empty-context decisions can start without stalling on an unneeded embedding", async () => {
  resetMetrics();
  const f = fixture({
    grouped: true,
    analyze: () => Promise.resolve(emptyDecision()),
  });
  const turn = utterance(23);
  turn.embedding = undefined;
  turn.embeddingPromise = deferred<number[]>().promise;
  await f.engine.evaluateUtterance(turn);
  expect(f.contexts).toHaveLength(1);
  const counters = getMetricsSnapshot().counters;
  expect(counters["pipeline.embedding_not_needed_total"]).toBe(1);
  expect(counters["pipeline.embedding_deadline_total"] ?? 0).toBe(0);
  f.engine.closeAll();
});

test("an older or altered commitment keeps semantic retrieval even for a new client", async () => {
  const original = utterance(1, "Atlas delivery is due in June.");
  const makeTurn = () => ({
    ...utterance(90, "Atlas now arrives in July."),
    embedding: undefined,
    embeddingPromise: deferred<number[]>().promise,
  });
  for (const history of [
    [],
    [{ ...original, text: "Atlas delivery is still tentative." }],
    [original],
  ]) {
    resetMetrics();
    const f = fixture(
      { grouped: true, analyze: () => Promise.resolve(emptyDecision()) },
      history
    );
    f.ledger.push({
      id: "due",
      utteranceId: original.utteranceId,
      statement: original.text,
      normalizedStatement: original.text,
      timestamp: original.timestamp,
      speaker: original.speaker,
      type: "timeline",
      status: "confirmed",
      relatedCommitments: [],
      topicId: "delivery",
      embedding: [1, 0],
    });
    await f.engine.evaluateUtterance(makeTurn());
    const visible = history[0] === original;
    expect(f.tier3.evaluate).toHaveBeenCalledTimes(visible ? 0 : 1);
    expect(
      getMetricsSnapshot().counters["pipeline.embedding_deadline_total"] ?? 0
    ).toBe(visible ? 0 : 1);
    f.engine.closeAll();
  }
});

test("only the current remote voice can suggest its own unique roster match, even when the classifier fails or invents a member", async () => {
  const f = fixture({
    analyze: () => {
      const result = analysis();
      if (result.classification) {
        result.classification.identityGuess = {
          index: "spk_1004",
          memberId: "unrelated",
        };
      }
      return Promise.resolve({ ...result, response: null });
    },
  });
  const remote = (i: number, text: string) => ({
    ...utterance(i, text),
    channel: 1,
    speaker: {
      speakerId: "spk_1002",
      isCurrentUser: false,
      type: "EXTERNAL" as const,
      diarizationIndices: [1002],
      confidence: 0,
      name: "Speaker 3",
    },
  });
  await f.engine.evaluateUtterance(remote(1, "Over to you, Grace."));
  await f.engine.evaluateUtterance(utterance(2, "Hi. I'm Grace."));
  expect(f.suggestions).toEqual([]);
  const contested = remote(27, "My name is Grace. I work with the client.");
  await f.engine.evaluateUtterance({
    ...contested,
    speaker: { ...contested.speaker, nameDisputed: true },
  });
  expect(f.suggestions).toEqual([]);
  await f.engine.evaluateUtterance(remote(3, "Hi. I'm Grace."));
  await f.engine.evaluateUtterance(remote(4, "Hello, my name is Grace."));
  expect(f.suggestions).toEqual([["live-test", "1002", "client-1", "Grace"]]);
  f.engine.closeSession("live-test");
  const second = fixture({
    analyze: async () => ({
      ...analysis(),
      classification: null,
      response: null,
    }),
  });
  await second.engine.evaluateUtterance(remote(5, "Hi, I am Grace."));
  expect(second.suggestions).toEqual([
    ["live-test", "1002", "client-1", "Grace"],
  ]);
});
