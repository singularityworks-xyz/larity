import { expect, mock, spyOn, test } from "bun:test";
import type { Utterance } from "../transcript/utterances/types";
import {
  analysis,
  deferred,
  emptyDecision,
  fixture,
  groupedRisk,
  recoveryFixtureStore,
  until,
  utterance,
} from "./engine-live.fixture";
import { checkpointSchema } from "./live/checkpoints";
import { decide } from "./live/comparison.fixture";
import type { LiveAnalyzer } from "./live/live-analyzer";
import { LiveDecisionAnalyzer } from "./live/live-decision";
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
    {
      grouped: true,
      cooldownMs: () => 60_000,
      analyze: () => Promise.reject(new Error("offline")),
    },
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

test("joined recovery rechecks each original turn after an earlier delivery changes a citation", async () => {
  const { store, records } = recoveryFixtureStore();
  const prior = utterance(0, "Delivery is due Friday.");
  const first = { ...utterance(1, "The delivery is now in July."), channel: 0 };
  const second = { ...utterance(2, "We will deliver in August."), channel: 0 };
  const history = [prior, first, second];
  let calls = 0;
  const risk = (index: number) => ({
    ...groupedRisk(index),
    evidenceId: `utterance:${prior.utteranceId}`,
    evidenceClause: 0,
  });
  const f = fixture(
    {
      grouped: true,
      analyze: (ctx) => {
        calls++;
        if (calls <= 2) {
          return Promise.resolve({ ...emptyDecision(), incomplete: true });
        }
        if (ctx.utterance.includes(";")) {
          return Promise.resolve({
            ...emptyDecision(),
            responses: [risk(0), risk(1)],
          });
        }
        return Promise.resolve(emptyDecision());
      },
    },
    {
      analysisStore: store,
      history,
      onPublish: () => {
        history[0] = {
          ...prior,
          text: "July and August are approved.",
          revision: 2,
        };
        return Promise.resolve();
      },
    }
  );
  f.engine.evaluateUtteranceQueued(first);
  f.engine.evaluateUtteranceQueued(second);
  await f.engine.waitForIdle("live-test");
  expect(f.alerts.map((a) => a.triggerUtteranceId)).toEqual([
    first.utteranceId,
  ]);
  expect(calls).toBe(4);
  expect(records.get(second.utteranceId)?.checkpoint.state).toBe("recovered");
  f.engine.closeAll();
});

test("a superseded or rewritten ledger promise cannot authorize a pending comparison", async () => {
  for (const change of [
    {},
    { status: "superseded" as const },
    { statement: "Atlas was always due in July." },
  ]) {
    const earlier = delivery(1);
    const f = fixture({
      grouped: true,
      analyze: (ctx) => {
        expect(ctx.matchedCommitments[0]?.commitment.id).toBe(earlier.id);
        Object.assign(earlier, change);
        const response = analysis().response;
        if (!response) {
          throw new Error("missing response");
        }
        return Promise.resolve({
          ...analysis(),
          response: {
            ...response,
            claimIndex: 0,
            evidenceId: `commitment:${earlier.id}`,
            evidenceClause: 0,
          },
        });
      },
    });
    f.ledger.push(earlier);
    const result = await f.engine.evaluateUtterance(overdueEmbedding());
    const valid = !Object.keys(change).length;
    expect(f.alerts).toHaveLength(valid ? 1 : 0);
    if (!valid) {
      expect(result.tier4Outcome?.incomplete).toBe(true);
    }
    f.engine.closeAll();
  }
});

test("stale comparison recovery cannot reopen an unrelated claim, including after restart", async () => {
  const prior = utterance(0, "Delivery is due Friday.");
  const turn = utterance(
    1,
    "We cannot deliver until June. I guarantee a search ranking."
  );
  const history = [prior, turn];
  const { store, records } = recoveryFixtureStore();
  const response = analysis().response;
  if (!response) {
    throw new Error("missing risk");
  }
  let calls = 0;
  const analyzer: LiveAnalyzer = {
    grouped: true,
    analyze: () => {
      if (calls++ === 0) {
        history[0] = {
          ...prior,
          text: "May is the signed deadline.",
          revision: 2,
        };
        return Promise.resolve({
          ...emptyDecision(),
          responses: [
            {
              ...response,
              claimIndex: 0,
              evidenceId: `utterance:${prior.utteranceId}`,
              evidenceClause: 0,
            },
            groupedRisk(1, true),
          ],
        });
      }
      return Promise.resolve({
        ...emptyDecision(),
        responses: [
          {
            ...response,
            severity: "critical" as const,
            claimIndex: 0,
            evidenceId: `utterance:${prior.utteranceId}`,
            evidenceClause: 0,
          },
          groupedRisk(0),
          groupedRisk(1),
        ],
      });
    },
  };
  const f = fixture(analyzer, { history, analysisStore: store });
  let saved: Parameters<typeof store.save>[1] | undefined;
  const write = store.save;
  store.save = (u, c) => {
    if (c.state === "deferred" && !saved) {
      saved = checkpointSchema.parse(JSON.parse(JSON.stringify(c)));
    }
    return write(u, c);
  };
  f.engine.evaluateUtteranceQueued(turn);
  await f.engine.waitForIdle(turn.sessionId);
  expect(f.alerts.map((a) => [a.claimIndex, a.routing])).toEqual([
    [1, "personal"],
    [0, "personal"],
  ]);
  expect(f.contexts[1]?.retryClaims).toEqual([0]);
  expect(records.get(turn.utteranceId)?.checkpoint.state).toBe("recovered");
  f.engine.closeAll();
  if (!saved) {
    throw new Error("missing deferred checkpoint");
  }
  records.set(turn.utteranceId, { utterance: turn, checkpoint: saved });
  const restarted = fixture(analyzer, { analysisStore: store, history });
  await restarted.engine.resumeAnalysis(turn.sessionId);
  await restarted.engine.waitForIdle(turn.sessionId);
  expect(restarted.contexts[0]?.retryClaims).toEqual([0]);
  expect(restarted.alerts.map((a) => a.claimIndex)).toEqual([0]);
  restarted.engine.closeAll();
});

test("a retry answering only for a different recipient cannot settle the stale claim", async () => {
  const turn = utterance(1);
  const { store, records } = recoveryFixtureStore();
  records.set(turn.utteranceId, {
    utterance: turn,
    checkpoint: {
      version: 1,
      state: "deferred",
      attempt: 1,
      retryClaims: [
        {
          claimIndex: 0,
          category: "self_contradiction",
          targetUserId: "previous-owner",
        },
      ],
    },
  });
  const response = analysis().response;
  if (!response) {
    throw new Error("missing response");
  }
  const f = fixture(
    {
      grouped: true,
      analyze: () =>
        Promise.resolve({
          ...emptyDecision(),
          responses: [{ ...response, claimIndex: 0 }],
        }),
    },
    { analysisStore: store }
  );
  await f.engine.resumeAnalysis(turn.sessionId);
  await f.engine.waitForIdle(turn.sessionId);
  expect(f.alerts).toEqual([]);
  expect(records.get(turn.utteranceId)?.checkpoint.state).toBe("unresolved");
  expect(records.get(turn.utteranceId)?.checkpoint.retryClaims).toEqual([
    {
      claimIndex: 0,
      category: "self_contradiction",
      targetUserId: "previous-owner",
    },
  ]);
  f.engine.closeAll();
});

test("a failed sibling delivery never broadens a stale comparison retry", async () => {
  const prior = utterance(0, "The signed deadline is Friday.");
  const turn = utterance(
    1,
    "Delivery slips to July. We guarantee first place. We guarantee a refund."
  );
  const history = [prior, turn];
  const { store, records } = recoveryFixtureStore();
  const response = analysis().response;
  if (!response) {
    throw new Error("missing risk");
  }
  const comparison = {
    ...response,
    severity: "critical" as const,
    claimIndex: 0,
    evidenceId: `utterance:${prior.utteranceId}`,
    evidenceClause: 0,
  };
  let calls = 0;
  let failed = false;
  const f = fixture(
    {
      grouped: true,
      analyze: () => {
        if (!calls++) {
          history[0] = {
            ...prior,
            text: "June is the signed deadline.",
            revision: 2,
          };
          return Promise.resolve({
            ...emptyDecision(),
            responses: [comparison, groupedRisk(1, true), groupedRisk(2, true)],
          });
        }
        return Promise.resolve({
          ...emptyDecision(),
          responses: [
            comparison,
            groupedRisk(1, true),
            groupedRisk(0),
            groupedRisk(2),
          ],
        });
      },
    },
    {
      history,
      analysisStore: store,
      onPublish: (alert) => {
        if (alert.claimIndex === 1 && !failed) {
          failed = true;
          return Promise.reject(new Error("transport interrupted"));
        }
        return Promise.resolve();
      },
    }
  );
  f.engine.evaluateUtteranceQueued(turn);
  await f.engine.waitForIdle(turn.sessionId);
  expect(f.alerts.filter((a) => a.routing === "shared")).toHaveLength(0);
  expect(f.contexts[1]?.retryClaims).toEqual([0, 1]);
  expect(f.alerts.filter((a) => a.recovered).map((a) => a.claimIndex)).toEqual([
    0, 1,
  ]);
  expect(records.get(turn.utteranceId)?.checkpoint.state).toBe("recovered");
  f.engine.closeAll();
});

test("a stale correction cannot withdraw a live warning during recovery or certify the rewritten turn", async () => {
  const { store, records } = recoveryFixtureStore();
  const prior = {
    ...utterance(0, "Give Atlas an 18% discount."),
    channel: 0,
    revision: 1,
  };
  const edit = {
    ...utterance(1, "Correction, give Atlas an 8% discount."),
    channel: 0,
    revision: 1,
  };
  const history = [prior, edit];
  let attempts = 0;
  const f = fixture(
    {
      grouped: true,
      analyze: (ctx) => {
        if (ctx.triggerUtteranceId === prior.utteranceId) {
          return Promise.resolve({
            ...emptyDecision(),
            responses: [groupedRisk(0)],
          });
        }
        if (++attempts === 1) {
          return Promise.resolve({ ...emptyDecision(), incomplete: true });
        }
        history[1] = {
          ...edit,
          text: "Keep the Atlas discount as it was.",
          revision: 2,
        };
        return Promise.resolve({
          ...emptyDecision(),
          corrections: ctx.correctionCandidates,
        });
      },
    },
    { history, analysisStore: store }
  );
  f.engine.evaluateUtteranceQueued(prior);
  await f.engine.waitForIdle("live-test");
  f.engine.evaluateUtteranceQueued(edit);
  await f.engine.waitForIdle("live-test");
  f.engine.closeAll();
  expect(f.alerts).toHaveLength(1);
  expect(f.removed).toHaveLength(0);
  expect(attempts).toBe(3);
  expect(records.get(edit.utteranceId)?.checkpoint.state).toBe("unresolved");
});

test("a silent paired decision cannot certify a changed transcript during live or recovery inference", async () => {
  for (const when of ["stable", "live", "recovery"]) {
    const turn = {
      ...utterance(1, "Our support is billed monthly."),
      revision: 1,
      channel: 0,
    };
    turn.speaker.confidence = 0;
    const history = [turn];
    const { store, records } = recoveryFixtureStore();
    let calls = 0;
    const f = fixture(
      {
        grouped: true,
        analyze: async (ctx) => {
          calls++;
          if (when === "recovery" && calls === 1) {
            return { ...emptyDecision(), incomplete: true };
          }
          const { result } = await decide([], ctx);
          if (when !== "stable") {
            history[0] = {
              ...turn,
              revision: 2,
              text: "Our support is always free.",
            };
          }
          return result;
        },
      },
      { history, analysisStore: store }
    );
    f.engine.evaluateUtteranceQueued(turn);
    await f.engine.waitForIdle(turn.sessionId);
    f.engine.closeAll();
    expect(f.alerts).toEqual([]);
    expect(records.get(turn.utteranceId)?.checkpoint.state, when).toBe(
      when === "stable" ? "complete" : "unresolved"
    );
    expect(calls).toBe(when === "stable" ? 1 : 3);
  }
});

test("a revised in-place turn can recover a critical disclosure after a stale quiet decision", async () => {
  const turn = {
    ...utterance(1, "Here is the public label."),
    revision: 1,
    channel: 0,
  };
  const { store, records } = recoveryFixtureStore();
  const revised = "The secret is blue.";
  const f = fixture(
    {
      grouped: true,
      analyze: async (ctx) => {
        if (ctx.utterance === revised) {
          return (
            await decide(
              [
                {
                  kind: "information_risk",
                  severity: "critical",
                  confidence: 1,
                  claim: 0,
                  ref: 0,
                  comparison: null,
                  assurance: null,
                },
              ],
              ctx
            )
          ).result;
        }
        const { result } = await decide([], ctx);
        Object.assign(turn, { revision: 2, text: revised });
        return result;
      },
    },
    { history: [turn], analysisStore: store }
  );
  f.engine.evaluateUtteranceQueued(turn);
  await f.engine.waitForIdle(turn.sessionId);
  f.engine.closeAll();
  expect(f.contexts.map((c) => c.utterance)).toEqual([
    "Here is the public label.",
    revised,
  ]);
  expect(f.alerts).toHaveLength(1);
  expect(f.alerts[0]).toMatchObject({
    category: "information_risk",
    recovered: true,
  });
  expect(records.get(turn.utteranceId)?.checkpoint.state).toBe("recovered");
});

test("restored recovery cannot silently rebind a scoped retry to changed words", async () => {
  const { store, records } = recoveryFixtureStore();
  const turn = utterance(1);
  records.set(turn.utteranceId, {
    utterance: turn,
    sourceTextChanged: true,
    checkpoint: {
      state: "deferred",
      version: 1,
      attempt: 1,
      retryClaims: [{ claimIndex: 0, category: "policy_violation" }],
    },
  });
  const f = fixture(
    { grouped: true, analyze: async () => emptyDecision() },
    { analysisStore: store }
  );
  await f.engine.resumeAnalysis(turn.sessionId);
  await f.engine.waitForIdle(turn.sessionId);
  f.engine.closeAll();
  expect(f.contexts).toHaveLength(0);
  expect(records.get(turn.utteranceId)?.checkpoint.state).toBe("unresolved");
});

for (const reject of ["complete", "recovering", "recovered", "unchanged"]) {
  test(`live recovery reloads only newer pending speech on rejected ${reject} write`, async () => {
    const { store, records } = recoveryFixtureStore();
    const original = {
      ...utterance(1, "We can offer five percent."),
      revision: 1,
    };
    const revised = {
      ...original,
      revision: 2,
      text: "We can offer twenty percent.",
    };
    const history = [original];
    const save = store.save;
    store.reload = async (id) => records.get(id);
    store.save = (turn, checkpoint) => {
      if (
        turn.revision === 1 &&
        (reject === "unchanged" ||
          (checkpoint.reason ?? checkpoint.state) === reject)
      ) {
        history[0] = reject === "unchanged" ? original : revised;
        records.set(turn.utteranceId, {
          utterance: history[0],
          sourceTextChanged: reject !== "unchanged",
          checkpoint: records.get(turn.utteranceId)?.checkpoint ?? {
            state: "pending",
            version: 1,
            attempt: 0,
          },
        });
        return Promise.resolve(false);
      }
      return save(turn, checkpoint);
    };
    const f = fixture(
      {
        grouped: true,
        analyze: async (context) => ({
          ...emptyDecision(),
          incomplete:
            (reject === "recovering" || reject === "recovered") &&
            f.contexts.length === 1,
          responses: context.utterance === revised.text ? [groupedRisk(0)] : [],
        }),
      },
      { analysisStore: store, history }
    );
    f.engine.evaluateUtteranceQueued(original);
    await f.engine.waitForIdle(original.sessionId);
    f.engine.closeAll();
    expect(f.contexts.map((c) => c.utterance)).toEqual([
      original.text,
      ...(reject === "recovered" ? [original.text] : []),
      ...(reject === "unchanged" ? [] : [revised.text]),
    ]);
    expect(f.alerts).toHaveLength(reject === "unchanged" ? 0 : 1);
    expect(records.get(original.utteranceId)?.checkpoint).toMatchObject(
      reject === "unchanged"
        ? { state: "pending" }
        : { state: "recovered", attempt: reject === "recovered" ? 3 : 2 }
    );
  });
}

test("republished echo reopens a completed turn once without rerunning the live pipeline", async () => {
  const { store, records } = recoveryFixtureStore();
  const turn = { ...utterance(1), revision: 1 };
  const echo = { ...turn, revision: 2, channel: 1 };
  const history = [turn];
  store.reload = async (id) => records.get(id);
  const f = fixture(
    { grouped: true, analyze: async () => emptyDecision() },
    { analysisStore: store, history }
  );
  f.engine.evaluateUtteranceQueued(turn);
  await f.engine.waitForIdle(turn.sessionId);
  history[0] = echo;
  records.set(turn.utteranceId, {
    utterance: echo,
    checkpoint: {
      state: "deferred",
      reason: "revised_source",
      attempt: 1,
      version: 1,
    },
  });
  await f.engine.resumeRevisedTurn(echo);
  await f.engine.waitForIdle(turn.sessionId);
  await f.engine.resumeRevisedTurn(echo);
  await f.engine.waitForIdle(turn.sessionId);
  f.engine.closeAll();
  expect(f.contexts).toHaveLength(2);
  expect(records.get(turn.utteranceId)?.checkpoint).toMatchObject({
    state: "recovered",
    attempt: 2,
  });
});

function rateLimitedMeeting(pauseMs: number, timeoutMs = 600) {
  const { store, records } = recoveryFixtureStore();
  const calls: number[] = [];
  const analyzer = new LiveDecisionAnalyzer({
    grouped: true,
    provider: "meta",
    timeoutMs,
    invoke: (prompt) => {
      calls.push(performance.now());
      if (calls.length === 1) {
        return Promise.reject(
          Object.assign(new Error("busy"), {
            status: 429,
            headers: new Headers({ "retry-after-ms": String(pauseMs) }),
          })
        );
      }
      return Promise.resolve({
        text: JSON.stringify({
          risks: prompt.includes("I guarantee support for free")
            ? [
                {
                  kind: "risky_commitment",
                  claim: 0,
                  ref: 0,
                  severity: "high",
                  confidence: 1,
                },
              ]
            : [],
        }),
        promptTokens: 41,
        completionTokens: 5,
      });
    },
  });
  const f = fixture(analyzer, { analysisStore: store });
  const turn = utterance(1);
  f.engine.evaluateUtteranceQueued(turn);
  return {
    ...f,
    turn,
    calls,
    checkpoint: (id = turn.utteranceId) => records.get(id)?.checkpoint,
  };
}

test("provider cooldown preserves recovery attempts until a real call can run", async () => {
  const f = rateLimitedMeeting(150);
  try {
    await f.engine.waitForIdle(f.turn.sessionId);
    expect(f.calls).toHaveLength(2);
    expect((f.calls[1] ?? 0) - (f.calls[0] ?? 0)).toBeGreaterThanOrEqual(150);
    expect(f.contexts).toHaveLength(2);
    expect(f.checkpoint()).toMatchObject({ attempt: 2, state: "recovered" });
  } finally {
    f.engine.closeAll();
  }
});

test("drain hands paused recovery to sealed review without waiting for a long cooldown", async () => {
  const f = rateLimitedMeeting(60_000);
  try {
    await until(() => !!f.checkpoint());
    await new Promise((resolve) => setTimeout(resolve, 50));
    await f.engine.drain(f.turn.sessionId);
    expect(f.calls).toHaveLength(1);
    expect(f.checkpoint()).toMatchObject({ attempt: 1, state: "deferred" });
    expect(f.contexts).toHaveLength(1);
  } finally {
    f.engine.closeAll();
  }
}, 1500);

test("drain leaves time for a decision inside the provider deadline", async () => {
  const started = deferred<void>();
  const analyzer = new LiveDecisionAnalyzer({
    grouped: true,
    provider: "meta",
    invoke: async () => {
      started.resolve();
      await new Promise((resolve) => setTimeout(resolve, 3150));
      return {
        text: JSON.stringify({
          risks: [
            {
              kind: "risky_commitment",
              claim: 0,
              ref: 0,
              severity: "high",
              confidence: 1,
            },
          ],
        }),
        promptTokens: 41,
        completionTokens: 5,
      };
    },
  });
  const { store, records } = recoveryFixtureStore();
  const f = fixture(analyzer, { analysisStore: store });
  const turn = utterance(1);
  try {
    f.engine.evaluateUtteranceQueued(turn);
    await started.promise;
    await f.engine.drain(turn.sessionId);
    expect(f.alerts.map((alert) => alert.category)).toContain(
      "risky_commitment"
    );
    expect(records.get(turn.utteranceId)?.checkpoint.state).toBe("complete");
  } finally {
    f.engine.closeAll();
  }
}, 6000);

test("a new urgent turn keeps its first live attempt only when the provider pause fits", async () => {
  for (const timeout of [600, 3500]) {
    const f = rateLimitedMeeting(150, timeout);
    try {
      await until(() => !!f.checkpoint());
      const next = utterance(2, "I guarantee support for free.");
      f.engine.evaluateUtteranceQueued(next);
      await f.engine.waitForIdle(next.sessionId);
      expect(f.alerts.map((a) => [a.category, a.targetUserId])).toEqual(
        timeout === 600 ? [] : [["risky_commitment", "ada"]]
      );
      if (timeout === 600) {
        expect(f.checkpoint(next.utteranceId)?.outcome?.findings).toHaveLength(
          1
        );
      }
      expect(f.checkpoint(next.utteranceId)).toMatchObject(
        timeout === 600
          ? { state: "recovered", attempt: 2 }
          : { state: "complete", attempt: 1 }
      );
      expect(f.checkpoint()).toMatchObject({ state: "recovered", attempt: 2 });
      expect(f.calls).toHaveLength(3);
    } finally {
      f.engine.closeAll();
    }
  }
});
