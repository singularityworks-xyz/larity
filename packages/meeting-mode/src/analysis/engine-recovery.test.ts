import { expect, mock, spyOn, test } from "bun:test";
import type { Utterance } from "../transcript/utterances/types";
import {
  analysis,
  deferred,
  fixture,
  until,
  utterance,
} from "./engine-live.fixture";
import type { AnalysisStore, StoredAnalysis } from "./live/checkpoints";
import type { LiveAnalyzer } from "./live/live-analyzer";
import { getMetricsSnapshot, resetMetrics } from "./metrics";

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
    { agenda: ["Renewal"] }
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
    {
      liveTier2Enricher: {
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
    { liveTier2Enricher: { enrich: failure } }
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
  const f = fixture(analyzer, { analysisStore: store });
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
  const after = fixture(analyzer, { analysisStore: store });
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
    { analysisStore: store }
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
  const first = fixture(analyzer, {
    liveTier2Enricher: {
      enrich: async () => {
        await blocked.promise;
        return { classification: null, usage: [] };
      },
    },
    analysisStore: store,
  });
  first.engine.evaluateUtteranceQueued(turn);
  await until(() => first.alerts.length === 1);
  const saved = records.get(turn.utteranceId)?.checkpoint;
  first.engine.closeAll();
  blocked.resolve();
  const replacement = fixture(analyzer, { analysisStore: store });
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
    { analysisStore: store }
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
    {
      enrichment: async () => ({
        text: JSON.stringify(analysis().classification),
        promptTokens: 131,
        completionTokens: 43,
      }),
    }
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
    { analysisStore: store, liveCostPolicy: "meter" }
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
      {
        history: recent,
        onPublish: () => {
          recent.push(late);
          return Promise.resolve();
        },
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

test("late topic resolution records only the topic whose clarity warning was delivered", async () => {
  for (const clarityTopicId of ["prior", undefined]) {
    const turn = {
      ...utterance(1, "Let's move on to the next speaker."),
      topicId: undefined,
    };
    const response = {
      ...groupedRisk(0),
      alertType: "missing_clarity" as const,
      severity: "medium" as const,
      clarityTopicId,
    };
    const f = fixture(
      {
        grouped: true,
        analyze: async () => ({
          ...analysis(),
          response,
          responses: [response],
        }),
      },
      { history: [{ ...turn, topicId: "arrival" }] }
    );
    const recorded = spyOn(f.speakerStateTracker, "recordClarity");
    await f.engine.evaluateUtterance(turn);
    expect(f.alerts).toHaveLength(1);
    expect(recorded.mock.calls).toEqual([
      ["live-test", clarityTopicId ?? "arrival"],
    ]);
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
    { analysisStore: store }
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

test("an altered promise still requires search and a visible promise needs no duplicate", async () => {
  const original = utterance(1, "Atlas delivery is due in June.");

  for (const history of [
    [{ ...original, text: "Atlas delivery is still tentative." }],
    [original],
  ]) {
    resetMetrics();
    const f = fixture(
      { grouped: true, analyze: () => Promise.resolve(emptyDecision()) },
      { history }
    );
    f.ledger.push(delivery(1));
    await f.engine.evaluateUtterance(overdueEmbedding());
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

function overdueEmbedding() {
  return {
    ...utterance(90, "Atlas now arrives in July."),
    embedding: undefined,
    embeddingPromise: deferred<number[]>().promise,
  };
}
function delivery(index: number, statement = "Atlas delivery is due in June.") {
  const turn = utterance(index, statement);
  return {
    id: `due-${index}`,
    utteranceId: turn.utteranceId,
    statement,
    normalizedStatement: statement,
    timestamp: turn.timestamp,
    speaker: turn.speaker,
    type: "timeline" as const,
    status: "confirmed" as const,
    relatedCommitments: [],
    topicId: "delivery",
    embedding: [1, 0],
  };
}
test("all older promises can be supplied verbatim without waiting on similarity when the complete ledger fits", async () => {
  const f = fixture({
    grouped: true,
    analyze: () => Promise.resolve(emptyDecision()),
  });
  const earlier = delivery(1);
  f.ledger.push(
    earlier,
    { ...delivery(2), status: "superseded" },
    { ...delivery(3), status: "contradicted" },
    delivery(90),
    delivery(99)
  );
  await f.engine.evaluateUtterance(overdueEmbedding());
  expect(f.tier3.evaluate).not.toHaveBeenCalled();
  expect(f.contexts[0]?.matchedCommitments).toEqual([
    { commitment: earlier, similarity: null },
  ]);
  f.engine.closeAll();
});
test("use search when historical text exceeds the direct budget, the ledger grows or memory could add facts", async () => {
  for (const reason of ["count", "size", "memory", "prompt"]) {
    const history = reason === "prompt" ? [utterance(4, "x".repeat(4799))] : [];
    const f = fixture(
      { grouped: true, analyze: () => Promise.resolve(emptyDecision()) },
      { history }
    );
    f.ledger.push(delivery(1, reason === "size" ? "a".repeat(641) : undefined));
    if (reason === "count") {
      f.ledger.push(delivery(2), delivery(3), delivery(4));
    }
    if (reason === "memory") {
      f.tier3.canSkipMemory = async () => false;
    }
    await f.engine.evaluateUtterance(overdueEmbedding());
    expect(f.tier3.evaluate).toHaveBeenCalledTimes(1);
    f.engine.closeAll();
  }
});
test("a very long earlier turn cannot hide a visible more recent commitment from the context check", async () => {
  const earlier = delivery(2);
  const history = [
    utterance(1, "z".repeat(4800)),
    utterance(2, earlier.statement),
  ];
  const f = fixture(
    { grouped: true, analyze: () => Promise.resolve(emptyDecision()) },
    { history }
  );
  f.ledger.push(earlier);
  await f.engine.evaluateUtterance(overdueEmbedding());
  expect(f.tier3.evaluate).not.toHaveBeenCalled();
  expect(f.contexts[0]?.matchedCommitments).toEqual([]);
  f.engine.closeAll();
});

test("lost vector service still supplies a short, complete promise ledger with no invented similarity", async () => {
  const f = fixture({
    grouped: true,
    analyze: () => Promise.resolve(emptyDecision()),
  });
  const earlier = { ...delivery(1), embedding: [] };
  f.ledger.push(earlier);
  await f.engine.evaluateUtterance({
    ...overdueEmbedding(),
    embeddingPromise: undefined,
  });
  expect(f.tier3.evaluate).toHaveBeenCalledTimes(1);
  expect(f.contexts[0]?.matchedCommitments).toEqual([
    { commitment: earlier, similarity: null },
  ]);
  f.engine.closeAll();
});

async function retryReplacement(
  failure: "once" | "always" | "omitted" | "delayed"
) {
  const { store, records } = recoveryFixtureStore();
  const original = {
    ...utterance(1, "We offer Atlas an 18% discount."),
    channel: 0,
  };
  const replacement = {
    ...utterance(2, "Correction, offer Atlas a 17% discount."),
    channel: 0,
  };
  const delivered: string[] = [];
  let attempts = 0;
  let checkpoint: StoredAnalysis | undefined;
  const f = fixture(
    {
      grouped: true,
      analyze: async (context) => ({
        ...emptyDecision(),
        incomplete:
          failure === "delayed" &&
          context.utterance === replacement.text &&
          !records.has(replacement.utteranceId),
        responses:
          failure === "omitted" && attempts
            ? []
            : [groupedRisk(0, false, false)],
        corrections: context.correctionCandidates,
      }),
    },
    {
      analysisStore: {
        ...store,
        save: (turn, record) => {
          if (
            turn.utteranceId === replacement.utteranceId &&
            record.attempt === 2
          ) {
            checkpoint = { utterance: turn, checkpoint: record };
          }
          return store.save(turn, record);
        },
      },
      onPublish: (alert) => {
        if (
          alert.triggerUtteranceId === replacement.utteranceId &&
          (++attempts === 1 || failure !== "once")
        ) {
          return Promise.reject(new Error("delivery unavailable"));
        }
        delivered.push(alert.id);
        return Promise.resolve();
      },
    }
  );
  f.engine.evaluateUtteranceQueued(original);
  await f.engine.waitForIdle("live-test");
  f.engine.evaluateUtteranceQueued(replacement);
  await f.engine.waitForIdle("live-test");
  f.engine.closeAll();
  return {
    removed: f.removed.map((a) => a.id),
    delivered,
    records,
    store,
    checkpoint,
    result: records.get(replacement.utteranceId)?.checkpoint,
  };
}

test("a failed or subsequently omitted replacement cannot withdraw the old warning in recovery", async () => {
  for (const failure of ["always", "omitted"] as const) {
    const { removed, delivered, result } = await retryReplacement(failure);
    expect(delivered).toHaveLength(1);
    expect(removed).toEqual([]);
    expect(result?.state).toBe("unresolved");
  }
});

test("a high-severity replacement must be delivered before the original is withdrawn", async () => {
  const { removed, delivered, result } = await retryReplacement("once");
  expect(delivered).toHaveLength(2);
  expect(removed).toEqual(delivered.slice(0, 1));
  expect(result?.state).toBe("recovered");
  expect(result?.outcome?.delivered?.map((r) => r.id)).toEqual(
    delivered.slice(1)
  );
  expect(result?.outcome?.findings).toBeUndefined();
});

test("a failed recovery delivery is remembered after restart even if the next decision omits the risk", async () => {
  const { store, records, checkpoint } = await retryReplacement("delayed");
  if (!checkpoint) {
    throw new Error("Missing checkpoint after failed delivery");
  }
  expect(checkpoint.checkpoint.outcome?.undelivered).toHaveLength(1);
  const id = checkpoint.utterance.utteranceId;
  records.set(id, checkpoint);
  const f = fixture(
    {
      grouped: true,
      analyze: async (context) => ({
        ...emptyDecision(),
        corrections: context.correctionCandidates,
      }),
    },
    { analysisStore: store }
  );
  await f.engine.resumeAnalysis("live-test");
  await f.engine.waitForIdle("live-test");
  expect(f.removed).toEqual([]);
  expect(records.get(id)?.checkpoint.state).toBe("unresolved");
  f.engine.closeAll();
});

test("queued recovery cannot route a new personal warning to a revoked teammate", async () => {
  const { store, records } = recoveryFixtureStore();
  const original = utterance(2, "We will include migration at no charge.");
  const prior = {
    ...original,
    channel: 1,
    revision: 1,
    speaker: {
      ...original.speaker,
      isCurrentUser: false,
      diarizationIndices: [1002],
    },
  };
  const history: Utterance[] = [prior];
  let attempts = 0;
  const f = fixture(
    {
      grouped: true,
      analyze: () => {
        if (++attempts === 1) {
          return Promise.resolve({ ...emptyDecision(), incomplete: true });
        }
        history[0] = {
          ...prior,
          revision: 2,
          speaker: {
            ...prior.speaker,
            type: "EXTERNAL",
            name: "Speaker 3",
            userId: undefined,
            speakerId: "spk_1002",
          },
        };
        return Promise.resolve({
          ...emptyDecision(),
          responses: [groupedRisk(0, true)],
        });
      },
    },
    { analysisStore: store, history }
  );
  f.engine.evaluateUtteranceQueued(prior);
  await f.engine.waitForIdle(prior.sessionId);
  expect(attempts).toBeGreaterThanOrEqual(2);
  expect(f.alerts).toHaveLength(0);
  expect(
    records.get(prior.utteranceId)?.checkpoint.outcome?.findings ?? []
  ).toHaveLength(0);
  f.engine.closeAll();
});
