import { expect, mock } from "bun:test";
import type { Alert } from "../alerts/types";
import type { Commitment } from "../commitment/types";
import { CostManager } from "../cost/manager";
import type { Utterance } from "../transcript/utterances/types";
import { MeetingPipelineEngine } from "./engine";
import type { PipelineFinalizerAdapter } from "./engine-types";
import type { AnalysisStore, StoredAnalysis } from "./live/checkpoints";
import type { LiveAnalysis, LiveAnalyzer } from "./live/live-analyzer";
import type { LiveTier2Enricher } from "./live/tier2-enrichment";
import { SpeakerStateTracker } from "./speaker-state/tracker";
import { Tier2Classifier, type Tier2InvokeResult } from "./tiers/tier2/tier2";
import { Tier3SearchEngine } from "./tiers/tier3/tier3";
import { Tier4DeepReasoner } from "./tiers/tier4/tier4";
import type { Tier4Context } from "./types";

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1000;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  expect(predicate()).toBe(true);
}

export function utterance(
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

export function analysis(): LiveAnalysis {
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

interface FixtureOptions {
  agenda?: string[];
  analysisStore?: AnalysisStore;
  enrichment?: () => Promise<Tier2InvokeResult>;
  history?: Utterance[];
  liveCostPolicy?: "legacy" | "meter";
  liveTier2Enricher?: LiveTier2Enricher;
  onPublish?: (alert: Alert) => Promise<void>;
  retiredOptions?: { offlineLegacyMode: true };
  speakerForAnalysis?: PipelineFinalizerAdapter["speakerForAnalysis"];
}

export function fixture(
  analyzer: LiveAnalyzer | undefined,
  {
    history = [],
    speakerForAnalysis,
    retiredOptions,
    enrichment,
    liveTier2Enricher,
    onPublish,
    agenda = [],
    analysisStore,
    liveCostPolicy = "legacy",
  }: FixtureOptions = {}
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
  const legacy = {
    ...retiredOptions,
    tier4: new Tier4DeepReasoner({ invoke: tier4Invoke }),
  };
  const engine = new MeetingPipelineEngine({
    ...legacy,
    onSpeakerIdentityGuessed: (...args) => {
      suggestions.push(args);
    },
    liveAnalyzer: analyzer && {
      requiresClassification: analyzer.requiresClassification,
      grouped: analyzer.grouped,
      timeoutMs: analyzer.timeoutMs,
      cooldownMs: (id) => analyzer.cooldownMs?.(id) ?? 0,
      analyze: (context, input, signal, options) => {
        contexts.push(context);
        return analyzer.analyze(context, input, signal, options);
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
    tier2: new Tier2Classifier({
      invoke: tier2Invoke,
      publishWarning: () => Promise.resolve(),
    }),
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
      speakerForAnalysis,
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

export function recoveryFixtureStore() {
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

export function groupedRisk(
  index: number,
  privateRisk = false,
  critical = true
) {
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

export const emptyDecision = () => ({
  ...analysis(),
  classification: null,
  response: null,
  responses: [],
});
