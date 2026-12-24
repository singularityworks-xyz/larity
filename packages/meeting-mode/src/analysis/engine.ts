import type { Alert } from "../alerts/types";
import { createAlert } from "../alerts/types";
import type { PreloadedContextPayload } from "../constraint/types";
import { CostManager } from "../cost/manager";
import {
  EMBER_ENABLED,
  LIVE_CLASSIFIER_MODEL,
  LIVE_DECISION_MODEL,
  LIVE_PIPELINE_CONCURRENCY,
  LIVE_SPECULATIVE_REASONING,
} from "../env";
import { createMeetingModeLogger } from "../logger";
import type { TopicState } from "../topic/types";
import type { Utterance } from "../transcript/utterances/types";
import type {
  CommitmentManagerAdapter,
  ConstraintManagerAdapter,
  PipelineEngineDependencies,
  PipelineEvaluationResult,
  PipelineFinalizerAdapter,
  Tier4AlertsPublisher,
} from "./engine-types";
import {
  applyBacklogShed,
  applyCostGates,
  applySpeakerAwareGate,
  isHighSignal,
  shouldRunLiveAnalysis,
  tier4PassesStructuralOverride,
} from "./evaluation-gates";
import { evaluateLegacyReasoning } from "./legacy-reasoning";
import { LiveCommitOrder } from "./live/commit-order";
import type { LiveAnalysis, LiveAnalyzer } from "./live/live-analyzer";
import { LiveDecisionAnalyzer } from "./live/live-decision";
import { LiveEvaluationScheduler } from "./live/live-scheduler";
import { candidate, DecisionPreviews } from "./live/previews";
import { LiveRevisions, replaces } from "./live/revisions";
import { incrementCounter, recordHistogram } from "./metrics";
import { PreFilter, type PreFilterDecision } from "./pre-filter";
import { SpeakerStateTracker } from "./speaker-state/tracker";
import type { SpeakerStateAlert } from "./speaker-state/types";
import { PredictivePreloader } from "./speculative/predictive-preloader";
import { SpeculativeProcessor } from "./speculative/processor";
import type { PartialUtterance } from "./speculative/types";
import { getSpeakerProcessingPriority } from "./speculative/types";
import {
  Tier1StructuralDetector,
  textMatchesTier1PricingPath,
} from "./tiers/tier1/tier1";
import { Tier2Classifier } from "./tiers/tier2/tier2";
import { Tier3SearchEngine } from "./tiers/tier3/tier3";
import type { Tier4DeepReasoner } from "./tiers/tier4/tier4";
import { buildAlertFromTier4Response } from "./tiers/tier4/tier4-alert";
import { assembleTier4Context } from "./tiers/tier4/tier4-context";
import type {
  Tier1Result,
  Tier2Classification,
  Tier2Input,
  Tier3Result,
  Tier4Context,
  Tier4Response,
} from "./types";

export type {
  PipelineEngineDependencies,
  PipelineEvaluationResult,
  Tier4AlertsPublisher,
  Tier4EvaluationSummary,
} from "./engine-types";

const WORD_SEPARATOR = /\s+/u;
const log = createMeetingModeLogger("pipeline-engine");

const PERF = {
  now: () => performance.now(),
};

interface SessionPipelineState {
  contextPayload: PreloadedContextPayload | null;
  hydrated: boolean;
  knownClientMembers: Array<{ id: string; name: string }>;
}

export class MeetingPipelineEngine {
  private readonly preFilter: PreFilter;
  private readonly tier1: Tier1StructuralDetector;
  private readonly tier2: Tier2Classifier;
  private readonly tier3: Tier3SearchEngine;
  private readonly sessions = new Map<string, SessionPipelineState>();

  private readonly finalizer: PipelineFinalizerAdapter;
  private readonly constraintManager: ConstraintManagerAdapter;
  private readonly commitmentManager: CommitmentManagerAdapter;
  private readonly getContextPayload: PipelineEngineDependencies["getContextPayload"];
  private readonly getCurrentTopicLabel: NonNullable<
    PipelineEngineDependencies["getCurrentTopicLabel"]
  >;
  private readonly tier4?: Tier4DeepReasoner;
  private readonly tier4Alerts?: Tier4AlertsPublisher;
  private readonly costManager: CostManager;
  private readonly speakerStateTracker: SpeakerStateTracker;
  private readonly getTopics: NonNullable<
    PipelineEngineDependencies["getTopics"]
  >;
  private readonly getAgendaItems: NonNullable<
    PipelineEngineDependencies["getAgendaItems"]
  >;
  private readonly getKnownClientMembers: NonNullable<
    PipelineEngineDependencies["getKnownClientMembers"]
  >;
  private readonly onSpeakerIdentityGuessed?: PipelineEngineDependencies["onSpeakerIdentityGuessed"];
  private readonly speculativeProcessor: SpeculativeProcessor;
  private readonly predictivePreloader: PredictivePreloader;
  private readonly onPipelineSessionClosed?: (sessionId: string) => void;
  private readonly evaluationChains = new Map<string, Promise<unknown>>();
  private readonly evaluationDepth = new Map<string, number>();
  private readonly liveAnalyzer?: LiveAnalyzer;
  private readonly liveScheduler: LiveEvaluationScheduler;
  private readonly previews = new DecisionPreviews();
  private readonly revisions = new Map<string, LiveRevisions>();
  private readonly liveCommitOrder = new LiveCommitOrder();
  private readonly sessionControllers = new Map<string, AbortController>();
  private readonly hydrationTasks = new Map<string, Promise<void>>();

  constructor(deps: PipelineEngineDependencies) {
    this.preFilter = deps.preFilter ?? new PreFilter();
    this.tier1 = deps.tier1 ?? new Tier1StructuralDetector();
    this.tier2 = deps.tier2 ?? new Tier2Classifier();
    this.tier3 = deps.tier3 ?? new Tier3SearchEngine();
    this.liveAnalyzer = deps.offlineLegacyMode
      ? undefined
      : (deps.liveAnalyzer ?? new LiveDecisionAnalyzer());
    this.liveScheduler = new LiveEvaluationScheduler(
      deps.liveConcurrency ?? LIVE_PIPELINE_CONCURRENCY
    );
    this.finalizer = deps.finalizer;
    this.constraintManager = deps.constraintManager;
    this.commitmentManager = deps.commitmentManager;
    this.getContextPayload = deps.getContextPayload;
    this.getCurrentTopicLabel =
      deps.getCurrentTopicLabel ?? (async () => undefined);
    this.tier4 = deps.tier4;
    this.tier4Alerts = deps.tier4Alerts;
    this.costManager = deps.costManager ?? new CostManager();
    this.speakerStateTracker =
      deps.speakerStateTracker ?? new SpeakerStateTracker();
    this.getTopics = deps.getTopics ?? (() => []);
    this.getAgendaItems = deps.getAgendaItems ?? (() => []);
    this.getKnownClientMembers = deps.getKnownClientMembers ?? (async () => []);
    this.onSpeakerIdentityGuessed = deps.onSpeakerIdentityGuessed;
    this.speculativeProcessor =
      deps.speculativeProcessor ??
      new SpeculativeProcessor({
        tier1: this.tier1,
        tier2: this.tier2,
        costManager: this.costManager,
        getKnownClientMembers: (sid) =>
          this.sessions.get(sid)?.knownClientMembers ?? [],
        getRecentSameSpeakerText: (sid, spkId, limit) =>
          this.finalizer.getRecentSameSpeakerText(sid, spkId, undefined, limit),
        getCurrentTopicLabel: (sid, topicId) =>
          this.getCurrentTopicLabel(sid, topicId),
      });
    this.predictivePreloader =
      deps.predictivePreloader ?? new PredictivePreloader();
    this.onPipelineSessionClosed = deps.onPipelineSessionClosed;
  }

  evaluateUtteranceQueued(
    utterance: Utterance,
    afterEvaluate?: (
      utterance: Utterance,
      result: PipelineEvaluationResult
    ) => Promise<void>
  ): void {
    const sessionId = utterance.sessionId;
    if (this.liveAnalyzer) {
      const enqueuePerf = PERF.now();
      const queuedAtMs = Date.now();
      const accepted = this.liveScheduler.enqueue(sessionId, async () => {
        recordHistogram("pipeline.queue_wait_ms", PERF.now() - enqueuePerf);
        try {
          const result = await this.evaluateUtterance(utterance, {
            queuedAtMs,
          });
          await afterEvaluate?.(utterance, result);
        } catch (error) {
          log.warn(
            { err: error, utteranceId: utterance.utteranceId },
            "Live evaluation failed"
          );
        }
      });
      if (!accepted) {
        incrementCounter("pipeline.live_queue_overflow_total");
      }
      return;
    }
    const enqueuePerf = PERF.now();
    const queuedAtMs = Date.now();
    this.evaluationDepth.set(
      sessionId,
      (this.evaluationDepth.get(sessionId) ?? 0) + 1
    );
    const previous = this.evaluationChains.get(sessionId) ?? Promise.resolve();
    const evaluated = previous.then(() => {
      recordHistogram("pipeline.queue_wait_ms", PERF.now() - enqueuePerf);
      const remaining = (this.evaluationDepth.get(sessionId) ?? 1) - 1;
      this.evaluationDepth.set(sessionId, remaining);
      return this.evaluateUtterance(utterance, {
        queuedAtMs,
        backlogDepth: remaining,
      });
    });
    const next = afterEvaluate
      ? evaluated.then((result) => afterEvaluate(utterance, result))
      : evaluated;

    const recovered = next.catch((error) => {
      log.warn(
        { err: error, utteranceId: utterance.utteranceId, sessionId },
        "Queued pipeline evaluation failed"
      );
    });

    this.evaluationChains.set(sessionId, recovered);
  }

  private runPreFilter(
    utterance: Utterance
  ): PreFilterDecision & { preFilterMs: number } {
    const preFilterStart = PERF.now();
    const decision = this.preFilter.evaluate(utterance);
    const preFilterMs = PERF.now() - preFilterStart;

    return {
      ...decision,
      preFilterMs,
    };
  }

  async evaluateUtterance(
    utterance: Utterance,
    options: { backlogDepth?: number; queuedAtMs?: number } = {}
  ): Promise<PipelineEvaluationResult> {
    if (this.liveAnalyzer) {
      return this.evaluateLiveUtterance(utterance, options.queuedAtMs);
    }
    const start = PERF.now();
    const queuedAtMs = options.queuedAtMs;
    const backlogDepth = options.backlogDepth ?? 0;
    await this.ensureSessionHydrated(utterance.sessionId);
    await this.ensureUtteranceEmbedding(utterance);

    const payload =
      this.sessions.get(utterance.sessionId)?.contextPayload ?? null;

    const speakerPriority = getSpeakerProcessingPriority(utterance.speaker);

    const preFilterResult = this.runPreFilter(utterance);

    if (preFilterResult.dropped) {
      return {
        dropped: true,
        dropReason: preFilterResult.reason,
        runTier4: false,
        tier4Outcome: { invoked: false },
        speakerPriority,
        latencies: {
          preFilterMs: preFilterResult.preFilterMs,
          pipelineBudgetMs: PERF.now() - start,
        },
      };
    }

    const speculativeMatch = this.speculativeProcessor.matchSpeculation(
      utterance.sessionId,
      utterance.text,
      utterance.speaker.speakerId
    );
    const speculativeHit = speculativeMatch.matched;
    const speculativeMismatchRatio = speculativeMatch.mismatchRatio;

    if (speculativeHit) {
      incrementCounter("pipeline.speculative_hits_total");
      log.info(
        {
          sessionId: utterance.sessionId,
          utteranceId: utterance.utteranceId,
          mismatchRatio: speculativeMismatchRatio,
        },
        "Speculative cache hit — using pre-computed Tier 2 classification"
      );
    } else {
      incrementCounter("pipeline.speculative_misses_total");
    }

    const tier1Start = PERF.now();
    const tier1Task = Promise.resolve(this.tier1.detect(utterance));

    const tier2Start = PERF.now();
    const tier2Task =
      speculativeHit && speculativeMatch.result
        ? Promise.resolve({
            classification: speculativeMatch.result.classification,
            isFallback: false,
            shouldStopForDeepReasoning: false,
            tier2CacheHit: false,
            speculativeHit: true,
          })
        : this.runTier2(utterance).then((r) => {
            recordHistogram("pipeline.tier2_ms", PERF.now() - tier2Start);
            return {
              ...r,
              speculativeHit: false,
            };
          });

    const recentEmbeddings = this.finalizer.getRecentEmbeddings(
      utterance.sessionId,
      10
    );
    const _tier3Start = PERF.now();
    const tier3Task = Promise.resolve(
      this.tier3.evaluate(
        utterance,
        payload,
        this.commitmentManager,
        recentEmbeddings
      )
    ).then((result) => {
      recordHistogram("pipeline.tier3_ms", PERF.now() - _tier3Start);
      return result;
    });

    const constraintTask = this.constraintManager
      .processUtterance(utterance)
      .catch((error) => {
        log.warn(
          { err: error, utteranceId: utterance.utteranceId },
          "Constraint processing failed in pipeline"
        );
        return;
      });

    const [tier1, tier2, tier3, _constraintOutcome] = await Promise.all([
      tier1Task,
      tier2Task,
      tier3Task,
      constraintTask,
    ]);
    if (speculativeHit && speculativeMatch.result) {
      await this.applyTier2SideEffects(
        utterance,
        speculativeMatch.result.classification
      );
    }

    const tier2Ms = PERF.now() - tier2Start;
    const tier1Ms = PERF.now() - tier1Start;

    this.speakerStateTracker.ingest(
      utterance.sessionId,
      utterance,
      tier2.classification
    );

    const speakerAlertsPublished = await this.publishSpeakerStateAlerts(
      utterance,
      tier2.classification
    );
    if (speakerAlertsPublished > 0 && queuedAtMs !== undefined) {
      recordHistogram(
        "pipeline.utterance_to_alert_ms",
        Date.now() - queuedAtMs
      );
    }

    const _gateStart = PERF.now();
    const highSignal = isHighSignal(tier1, tier2.classification);

    // Respect Tier 2 "low-value / filler" gate for the whole Tier 4 call: Tier 3
    // ledger/memory hits can otherwise force Tier 4 on every greeting when embeddings
    // loosely match hydrated commitments — wasteful and breaks the tiered design.
    // Structural Tier 1 hits (API keys, passwords, pricing, blocklist) override the
    // stop — they always need Tier 4 reasoning regardless of Tier 2 classification.
    // A Tier 2 *fallback* (provider unreachable) stops deep reasoning too, but a
    // Tier 3 contradiction re-opens it: unknown input plus a ledger/memory hit
    // is worth one deep look, while unknown input alone is not.
    const tier2Stop =
      tier2.shouldStopForDeepReasoning &&
      !(tier2.isFallback === true && tier3.forceTier4);
    let runTier4 =
      tier4PassesStructuralOverride(tier1, tier2Stop) &&
      (highSignal || tier3.forceTier4);

    runTier4 = applySpeakerAwareGate(
      runTier4,
      speakerPriority,
      tier1,
      tier2.classification
    );

    const sessionCost = await this.costManager.getSessionCost(
      utterance.sessionId
    );

    const { runTier4: gatedTier4, suppressReason: _tier4SuppressReason } =
      applyCostGates(
        this.costManager,
        runTier4,
        utterance.sessionId,
        sessionCost,
        tier1,
        tier2.classification
      );
    runTier4 = gatedTier4;
    runTier4 = applyBacklogShed(runTier4, backlogDepth, utterance);

    const { tier4Response, tier4Outcome, tier4Ms } =
      await evaluateLegacyReasoning({
        utterance,
        runTier4,
        tier4: this.tier4,
        tier4Alerts: this.tier4Alerts,
        costManager: this.costManager,
        assembleContext: () =>
          this.makeLegacyContext(
            utterance,
            tier1,
            tier2.classification,
            tier3,
            payload
          ),
      });

    if (tier4Outcome.invoked && tier4Ms !== undefined) {
      recordHistogram("pipeline.tier4_ms", tier4Ms);
    }
    if (
      tier4Outcome.surfaced &&
      queuedAtMs !== undefined &&
      speakerAlertsPublished === 0
    ) {
      recordHistogram(
        "pipeline.utterance_to_alert_ms",
        Date.now() - queuedAtMs
      );
    }

    const gateMs = PERF.now() - _gateStart;
    const totalMs = PERF.now() - start;

    return {
      dropped: false,
      tier1,
      tier2: tier2.classification,
      tier2StopDeepReasoning: tier2.shouldStopForDeepReasoning,
      tier3,
      tier4Response,
      tier4Outcome,
      runTier4,
      tier2CacheHit: tier2.tier2CacheHit,
      speculativeHit,
      speculativeMismatchRatio,
      speakerPriority,
      sessionCost,
      latencies: {
        preFilterMs: preFilterResult.preFilterMs,
        tier1Ms,
        tier2Ms,
        gateMs,
        tier4Ms,
        pipelineBudgetMs: totalMs,
      },
    };
  }

  async drain(sessionId: string) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.waitForIdle(sessionId),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            incrementCounter("pipeline.drain_timeout_total");
            this.previews.clear(sessionId);
            this.sessionControllers.get(sessionId)?.abort();
            this.liveScheduler.closeSession(sessionId);
            resolve();
          }, 3000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async waitForIdle(sessionId: string): Promise<void> {
    await this.liveScheduler.waitForIdle(sessionId);
    await this.evaluationChains.get(sessionId);
  }

  private getSessionController(sessionId: string): AbortController {
    let controller = this.sessionControllers.get(sessionId);
    if (!controller) {
      controller = new AbortController();
      this.sessionControllers.set(sessionId, controller);
    }
    return controller;
  }

  private recordDecisionCost(sessionId: string, analysis: LiveAnalysis) {
    if (analysis.promptTokens || analysis.completionTokens) {
      this.costManager
        .recordCost(
          sessionId,
          analysis.promptTokens,
          analysis.completionTokens,
          LIVE_DECISION_MODEL
        )
        .catch((error) =>
          log.warn({ err: error }, "Live analysis cost recording failed")
        );
    }
  }
  private liveRequest(
    utterance: Utterance,
    recentUtterances: Utterance[],
    revisions: LiveRevisions,
    tier1: Tier1Result,
    tier3: Tier3Result,
    topicLabel?: string
  ) {
    const { sessionId } = utterance;
    const payload = this.sessions.get(sessionId)?.contextPayload ?? null;
    const unknown: Tier2Classification = {
      intent: "general",
      commitmentType: null,
      tone: "neutral",
      riskSignals: [],
      extractedData: {},
      confidence: 0,
    };
    const input: Tier2Input = {
      utterance: utterance.text,
      speaker: utterance.speaker,
      recentSameSpeaker: recentUtterances
        .filter((u) => u.speaker.speakerId === utterance.speaker.speakerId)
        .slice(-3)
        .map((u) => u.text),
      topicLabel,
      structuralPricingCue: tier1.pricingHit,
      knownClientMembers:
        this.sessions.get(sessionId)?.knownClientMembers ?? [],
    };
    const context = assembleTier4Context({
      utterance,
      topicSummary: topicLabel ?? "",
      tier1,
      tier2: unknown,
      tier3,
      payload,
      recentUtterances,
      allCommitments: this.commitmentManager
        .getAll(sessionId)
        .filter(
          (c) =>
            c.utteranceId !== utterance.utteranceId &&
            !revisions.superseded(c.utteranceId) &&
            c.timestamp <= utterance.timestamp
        ),
      allConstraints: this.constraintManager.getAll(sessionId),
      speakerStates: this.speakerStateTracker.getSummaries(sessionId),
    });

    return { context, input, unknown };
  }

  async previewDecision(turn: Utterance, stage: "partial" | "pending") {
    const analyzer = this.liveAnalyzer;
    if (
      !(analyzer?.previewKey && candidate(turn.text, stage)) ||
      turn.channel === undefined ||
      turn.speaker.confidence <= 0 ||
      !turn.speaker.userId
    ) {
      return;
    }
    const { sessionId } = turn;
    const signal = this.getSessionController(sessionId).signal;
    const [, cost, label] = await Promise.all([
      this.ensureSessionHydrated(sessionId),
      this.costManager.getSessionCost(sessionId),
      this.getCurrentTopicLabel(sessionId, turn.topicId),
    ]);
    if (signal.aborted || this.costManager.isWarningMode(cost)) {
      return;
    }
    const revisions = this.revisions.get(sessionId) ?? new LiveRevisions();
    const recent = this.finalizer
      .getRecentUtterancesChronological(sessionId, {
        excludeUtteranceId: stage === "pending" ? turn.utteranceId : undefined,
        limit: 48,
      })
      .filter(
        (u) =>
          !revisions.superseded(u.utteranceId) && u.timestamp <= turn.timestamp
      );
    const { context, input } = this.liveRequest(
      turn,
      recent,
      revisions,
      this.tier1.detect(turn),
      {
        memoryStatus: "unavailable",
        memoryMatches: [],
        ledgerMatches: [],
        forceTier4: false,
        noveltyScore: 0,
      },
      label
    );
    const key = analyzer.previewKey(context);
    if (!key) {
      return;
    }
    this.previews.start(turn, stage, key, async () => {
      const result = await analyzer.analyze(context, input, signal);
      if (!signal.aborted) {
        this.recordDecisionCost(sessionId, result);
      }
      return result;
    });
  }

  private async decide(
    analyzer: LiveAnalyzer,
    turn: Utterance,
    context: Tier4Context,
    input: Tier2Input,
    signal: AbortSignal
  ) {
    const result = await this.previews.take(turn, () =>
      analyzer.previewKey?.(context)
    );
    if (result || signal.aborted) {
      return (
        result ?? {
          classification: null,
          response: null,
          promptTokens: 0,
          completionTokens: 0,
        }
      );
    }
    return analyzer.analyze(context, input, signal);
  }

  private async evaluateLiveUtterance(
    utterance: Utterance,
    queuedAtMs?: number
  ): Promise<PipelineEvaluationResult> {
    const start = PERF.now();
    const { sessionId } = utterance;
    const signal = this.getSessionController(sessionId).signal;
    // Run before any I/O so duplicate handling follows arrival order.
    const preFilter = this.runPreFilter(utterance);
    const emptyResult = (): PipelineEvaluationResult => ({
      mode: "live",
      dropped: signal.aborted || preFilter.dropped,
      dropReason: signal.aborted ? "session_closed" : preFilter.reason,
      runTier4: false,
      tier4Outcome: { invoked: false },
      latencies: {
        preFilterMs: preFilter.preFilterMs,
        pipelineBudgetMs: PERF.now() - start,
      },
    });
    if (preFilter.dropped) {
      return emptyResult();
    }

    const revisions = this.revisions.get(sessionId) ?? new LiveRevisions();
    this.revisions.set(sessionId, revisions);
    // Capture history before inference; a slow request must not see later speech.
    const recentUtterances = this.finalizer
      .getRecentUtterancesChronological(sessionId, {
        excludeUtteranceId: utterance.utteranceId,
        limit: 48,
      })
      .filter(
        (u) =>
          u.utteranceId !== utterance.utteranceId &&
          !revisions.superseded(u.utteranceId) &&
          u.timestamp <= utterance.timestamp
      )
      .map((u) => ({ ...u, speaker: { ...u.speaker } }));
    const commit = this.liveCommitOrder.begin(sessionId);
    try {
      const retrievalStart = PERF.now();
      const [, , topicLabel] = await Promise.all([
        this.ensureSessionHydrated(sessionId),
        this.ensureUtteranceEmbedding(utterance, 150),
        this.getCurrentTopicLabel(sessionId, utterance.topicId),
      ]);
      if (signal.aborted) {
        return emptyResult();
      }
      const payload = this.sessions.get(sessionId)?.contextPayload ?? null;
      const tier1 = this.tier1.detect(utterance);
      const [tier3, sessionCost] = await Promise.all([
        this.tier3.evaluate(
          utterance,
          payload,
          this.commitmentManager,
          recentUtterances
            .flatMap((u) => (u.embedding ? [u.embedding] : []))
            .slice(-10)
        ),
        this.costManager.getSessionCost(sessionId),
      ]);
      const retrievalMs = PERF.now() - retrievalStart;
      recordHistogram("pipeline.retrieval_ms", retrievalMs);
      if (signal.aborted) {
        return emptyResult();
      }
      const runAnalysis = shouldRunLiveAnalysis(
        this.costManager,
        sessionCost,
        tier1,
        tier3
      );
      const { context, input, unknown } = this.liveRequest(
        utterance,
        recentUtterances,
        revisions,
        tier1,
        tier3,
        topicLabel
      );
      const analysisStart = PERF.now();
      const decision =
        runAnalysis && this.liveAnalyzer
          ? this.decide(this.liveAnalyzer, utterance, context, input, signal)
          : {
              classification: null,
              response: null,
              promptTokens: 0,
              completionTokens: 0,
            };
      const enrichment = this.startLiveEnrichment(
        runAnalysis,
        input,
        sessionId
      );
      const analysis = await decision;
      const analysisMs = PERF.now() - analysisStart;
      if (runAnalysis) {
        recordHistogram("pipeline.analysis_ms", analysisMs);
      }
      this.recordDecisionCost(sessionId, analysis);
      if (signal.aborted) {
        return emptyResult();
      }
      await this.retractCorrection(
        revisions,
        utterance,
        recentUtterances.at(-1),
        analysis
      );
      if (signal.aborted) {
        return emptyResult();
      }
      const surfaced = await this.publishLiveAlert(
        revisions,
        utterance,
        analysis.response,
        queuedAtMs
      );
      await commit.ready;
      if (signal.aborted) {
        return emptyResult();
      }
      const classification = enrichment
        ? await enrichment
        : analysis.classification;
      await this.commitLiveState(utterance, classification, signal);

      return {
        mode: "live",
        dropped: false,
        runTier4: runAnalysis,
        sessionCost,
        tier1,
        tier2: classification ?? unknown,
        tier3,
        tier4Response: analysis.response,
        tier4Outcome: { invoked: runAnalysis, surfaced, latencyMs: analysisMs },
        latencies: {
          preFilterMs: preFilter.preFilterMs,
          retrievalMs,
          analysisMs,
          tier4Ms: runAnalysis ? analysisMs : undefined,
          pipelineBudgetMs: PERF.now() - start,
        },
      };
    } finally {
      commit.release();
    }
  }

  private startLiveEnrichment(
    run: boolean,
    input: Tier2Input,
    sessionId: string
  ): Promise<Tier2Classification> | undefined {
    if (!(run && this.liveAnalyzer?.requiresClassification)) {
      return;
    }
    return this.tier2.classify(input, sessionId).then((outcome) => {
      this.costManager
        .recordCost(
          sessionId,
          outcome.promptTokens ?? 0,
          outcome.completionTokens ?? 0,
          LIVE_CLASSIFIER_MODEL
        )
        .catch((error) =>
          log.warn({ err: error }, "Enrichment cost recording failed")
        );
      return outcome.classification;
    });
  }

  private async retractCorrection(
    revisions: LiveRevisions,
    utterance: Utterance,
    prior: Utterance | undefined,
    analysis: LiveAnalysis
  ) {
    if (
      prior &&
      this.tier4Alerts &&
      analysis.correctedUtteranceId === prior.utteranceId &&
      replaces(utterance, prior)
    ) {
      await revisions
        .retract(this.tier4Alerts, prior)
        .catch((error) => log.warn({ err: error }, "Live retraction failed"));
    }
  }
  private async publishLiveAlert(
    revisions: LiveRevisions,
    utterance: Utterance,
    response: Tier4Response | null,
    queuedAtMs?: number
  ): Promise<boolean> {
    if (!(response && this.tier4Alerts)) {
      return false;
    }
    const alert = buildAlertFromTier4Response({
      response,
      triggerUtteranceId: utterance.utteranceId,
      speaker: utterance.speaker,
      topicId: utterance.topicId,
    });
    if (!alert) {
      return false;
    }
    try {
      if (
        !(await revisions.publish(this.tier4Alerts, utterance.sessionId, alert))
      ) {
        return false;
      }
      if (queuedAtMs !== undefined) {
        recordHistogram(
          "pipeline.utterance_to_alert_ms",
          Date.now() - queuedAtMs
        );
      }
      return true;
    } catch (error) {
      log.warn({ err: error }, "Live alert publication failed");
      return false;
    }
  }

  private async commitLiveState(
    utterance: Utterance,
    classification: Tier2Classification | null,
    signal: AbortSignal
  ): Promise<void> {
    await this.constraintManager.processUtterance(utterance).catch((error) => {
      log.warn({ err: error }, "Live constraint update failed");
    });
    if (!classification || signal.aborted) {
      return;
    }
    await this.applyTier2SideEffects(utterance, classification, signal);
    if (signal.aborted) {
      return;
    }
    this.speakerStateTracker.ingest(
      utterance.sessionId,
      utterance,
      classification
    );
    if (classification.identityGuess) {
      const guess = classification.identityGuess;
      this.onSpeakerIdentityGuessed?.(
        utterance.sessionId,
        guess.index,
        guess.memberId
      );
    }
  }

  async evaluatePartial(partial: PartialUtterance): Promise<void> {
    if (this.liveAnalyzer) {
      if (LIVE_SPECULATIVE_REASONING && candidate(partial.text, "partial")) {
        await this.previewDecision(
          {
            ...partial,
            utteranceId: "preview",
            duration: partial.duration ?? 0,
            startOffset: partial.startOffset ?? 0,
            confidenceScore: partial.confidence,
            wordCount: partial.text.split(WORD_SEPARATOR).length,
            mergedCount: 1,
          },
          "partial"
        );
      } else if (EMBER_ENABLED) {
        await this.ensureSessionHydrated(partial.sessionId);
      }
      return;
    }
    await this.ensureSessionHydrated(partial.sessionId);

    const sessionCost = await this.costManager.getSessionCost(
      partial.sessionId
    );
    if (this.costManager.isWarningMode(sessionCost)) {
      incrementCounter("pipeline.speculative_cost_gated_total");
      log.info(
        { sessionId: partial.sessionId, sessionCost },
        "Speculation disabled — session cost warning mode reached"
      );
      return;
    }

    this.speculativeProcessor.processPartial(partial);

    const topics = this.predictivePreloader.predictTopics(partial.text);
    if (topics.length > 0) {
      this.predictivePreloader.prefetch(partial.sessionId, topics);
    }
  }

  private async publishSpeakerStateAlerts(
    utterance: Utterance,
    tier2Classification: Tier2Classification
  ): Promise<number> {
    const alerts = this.speakerStateTracker.checkAlerts(
      utterance.sessionId,
      utterance,
      tier2Classification,
      this.getTopics(utterance.sessionId),
      this.getAgendaItems(utterance.sessionId),
      false
    );

    if (alerts.length === 0 || !this.tier4Alerts) {
      return 0;
    }

    const publisher = this.tier4Alerts;

    let published = 0;
    await Promise.all(
      alerts.map(async (ssAlert) => {
        try {
          await publisher.publish(
            utterance.sessionId,
            speakerStateAlertToAlert(ssAlert, utterance)
          );
          published += 1;
        } catch (error) {
          log.warn(
            { err: error, utteranceId: utterance.utteranceId },
            "Speaker state alert publishing failed"
          );
        }
      })
    );
    return published;
  }

  private async makeLegacyContext(
    utterance: Utterance,
    tier1: Tier1Result,
    tier2Classification: Tier2Classification,
    tier3: Tier3Result,
    payload: PreloadedContextPayload | null
  ) {
    const topicSummaryRaw = await this.getCurrentTopicLabel(
      utterance.sessionId,
      utterance.topicId
    );
    const topicSummary =
      typeof topicSummaryRaw === "string" ? topicSummaryRaw : "";

    const recentUtterances = this.finalizer.getRecentUtterancesChronological(
      utterance.sessionId,
      { excludeUtteranceId: utterance.utteranceId, limit: 48 }
    );

    return assembleTier4Context({
      utterance,
      topicSummary,
      tier1,
      tier2: tier2Classification,
      tier3,
      payload,
      recentUtterances,
      allCommitments: this.commitmentManager.getAll(utterance.sessionId),
      allConstraints: this.constraintManager.getAll(utterance.sessionId),
      speakerStates: this.speakerStateTracker.getSummaries(utterance.sessionId),
    });
  }

  closeSession(sessionId: string): void {
    this.previews.clear(sessionId);
    this.sessionControllers.get(sessionId)?.abort();
    this.sessionControllers.delete(sessionId);
    this.hydrationTasks.delete(sessionId);
    this.liveScheduler.closeSession(sessionId);
    this.revisions.get(sessionId)?.close();
    this.revisions.delete(sessionId);
    this.liveCommitOrder.closeSession(sessionId);
    this.preFilter.closeSession(sessionId);
    this.costManager
      .closeSession(sessionId)
      .catch((err: unknown) =>
        log.error({ err, sessionId }, "Usage cleanup failed")
      );
    this.tier1.closeSession(sessionId);
    this.speakerStateTracker.closeSession(sessionId);
    this.evaluationChains.delete(sessionId);
    this.evaluationDepth.delete(sessionId);
    this.speculativeProcessor.closeSession(sessionId);
    this.predictivePreloader.closeSession(sessionId);
    this.sessions.delete(sessionId);
    this.onPipelineSessionClosed?.(sessionId);
  }

  closeAll(): void {
    for (const controller of this.sessionControllers.values()) {
      controller.abort();
    }
    this.previews.clear();
    this.sessionControllers.clear();
    this.hydrationTasks.clear();
    this.liveScheduler.closeAll();
    this.liveCommitOrder.closeAll();
    this.preFilter.closeAll();
    this.tier1.closeAll();
    this.speakerStateTracker.closeAll();
    this.evaluationChains.clear();
    this.evaluationDepth.clear();
    this.speculativeProcessor.closeAll();
    this.predictivePreloader.closeAll();
    this.sessions.clear();
  }

  private async applyTier2SideEffects(
    utterance: Utterance,
    classification: Tier2Classification,
    signal?: AbortSignal
  ): Promise<void> {
    if (signal?.aborted) {
      return;
    }
    const { sessionId, embedding, topicId } = utterance;
    if (classification.topicDelta && topicId) {
      await this.finalizer.applyTier2TopicDelta(
        sessionId,
        topicId,
        classification.topicDelta
      );
    }

    if (signal?.aborted) {
      return;
    }
    await this.maybeWriteCommitment(utterance, embedding, { classification });
  }

  private async runTier2(utterance: Utterance): Promise<{
    classification: Tier2Classification;
    isFallback?: boolean;
    shouldStopForDeepReasoning: boolean;
    tier2CacheHit?: boolean;
  }> {
    const { sessionId, text } = utterance;
    const recentSameSpeaker = this.finalizer.getRecentSameSpeakerText(
      sessionId,
      utterance.speaker.speakerId,
      utterance.utteranceId,
      3
    );

    const topicLabel = await this.getCurrentTopicLabel(
      sessionId,
      utterance.topicId
    );

    const knownClientMembers =
      this.sessions.get(sessionId)?.knownClientMembers ?? [];

    const input: Tier2Input = {
      utterance: text,
      speaker: utterance.speaker,
      recentSameSpeaker,
      topicLabel,
      structuralPricingCue: textMatchesTier1PricingPath(text),
      knownClientMembers,
    };

    const tier2 = await this.tier2.classify(input, sessionId);

    if (
      (tier2.promptTokens && tier2.promptTokens > 0) ||
      (tier2.completionTokens && tier2.completionTokens > 0)
    ) {
      this.costManager
        .recordCost(
          sessionId,
          tier2.promptTokens || 0,
          tier2.completionTokens || 0,
          LIVE_CLASSIFIER_MODEL
        )
        .catch((err) =>
          log.warn(
            { err, utteranceId: utterance.utteranceId },
            "Tier2 cost recording failed"
          )
        );
    }

    await this.applyTier2SideEffects(utterance, tier2.classification);

    if (tier2.classification.identityGuess && this.onSpeakerIdentityGuessed) {
      try {
        this.onSpeakerIdentityGuessed(
          sessionId,
          tier2.classification.identityGuess.index,
          tier2.classification.identityGuess.memberId
        );
      } catch (error) {
        log.warn(
          {
            err: error,
            sessionId,
            index: tier2.classification.identityGuess.index,
            memberId: tier2.classification.identityGuess.memberId,
          },
          "onSpeakerIdentityGuessed hook failed"
        );
      }
    }

    return { ...tier2, tier2CacheHit: false };
  }

  private async maybeWriteCommitment(
    utterance: Utterance,
    embedding: number[] | undefined,
    tier2: { classification: Tier2Classification }
  ): Promise<void> {
    if (
      tier2.classification.intent !== "commitment" &&
      tier2.classification.intent !== "decision"
    ) {
      return;
    }

    const type =
      tier2.classification.commitmentType ??
      (tier2.classification.intent === "decision" ? "scope" : "general");

    try {
      await this.commitmentManager.addCommitment(utterance.sessionId, {
        statement: utterance.text,
        normalizedStatement: utterance.text,
        speaker: utterance.speaker,
        topicId: utterance.topicId ?? "general",
        type,
        timestamp: utterance.timestamp,
        utteranceId: utterance.utteranceId,
        embedding: embedding ?? [],
        extractedData: {
          deadline: tier2.classification.extractedData.deadline,
          quantity: tier2.classification.extractedData.quantity,
          scope: tier2.classification.extractedData.scope
            ? [tier2.classification.extractedData.scope]
            : undefined,
          amount: tier2.classification.extractedData.amount,
          currency: tier2.classification.extractedData.currency,
        },
      });
    } catch (error) {
      log.warn(
        { err: error, utteranceId: utterance.utteranceId },
        "Commitment write failed in tier2"
      );
    }
  }

  private ensureSessionHydrated(sessionId: string): Promise<void> {
    const pending = this.hydrationTasks.get(sessionId);
    if (pending) {
      return pending;
    }
    const controller = this.getSessionController(sessionId);
    const task = this.hydrateSession(sessionId, controller.signal).finally(
      () => {
        if (this.hydrationTasks.get(sessionId) === task) {
          this.hydrationTasks.delete(sessionId);
        }
      }
    );
    this.hydrationTasks.set(sessionId, task);
    return task;
  }

  private async hydrateSession(
    sessionId: string,
    signal: AbortSignal
  ): Promise<void> {
    const existing = this.sessions.get(sessionId);
    if (existing?.hydrated) {
      return;
    }

    const contextPayload = await this.getContextPayload(sessionId);
    if (signal.aborted) {
      return;
    }
    const memberTask = this.getKnownClientMembers(sessionId).catch((error) => {
      log.warn(
        { err: error, sessionId },
        "Known client members lookup failed; proceeding without candidates"
      );
      return [];
    });
    const [, , , knownClientMembers] = await Promise.all([
      this.constraintManager.ensureHydrated(sessionId, contextPayload),
      this.commitmentManager.hydrateSession(sessionId),
      this.costManager.primeSessionCost(sessionId),
      memberTask,
    ]);
    if (signal.aborted) {
      return;
    }
    this.tier1.seedContext(sessionId, contextPayload);
    if (contextPayload) {
      this.predictivePreloader.seedFromContext(sessionId, contextPayload);
    }

    this.sessions.set(sessionId, {
      hydrated: true,
      contextPayload,
      knownClientMembers,
    });
    log.info({ sessionId }, "Pipeline session hydrated");
  }

  async refreshSessionMembers(sessionId: string): Promise<void> {
    try {
      const members = await this.getKnownClientMembers(sessionId);
      const state = this.sessions.get(sessionId);
      if (state) {
        state.knownClientMembers = members;
      }
    } catch (error) {
      log.warn(
        { err: error, sessionId },
        "Client members refresh failed; keeping cached list"
      );
    }
  }

  private async ensureUtteranceEmbedding(
    utterance: Utterance,
    budgetMs?: number
  ): Promise<void> {
    if (utterance.embedding && utterance.embedding.length > 0) {
      return;
    }
    if (!utterance.embeddingPromise) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const resolved = budgetMs
        ? await Promise.race([
            utterance.embeddingPromise,
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => {
                incrementCounter("pipeline.embedding_deadline_total");
                resolve(undefined);
              }, budgetMs);
            }),
          ])
        : await utterance.embeddingPromise;
      if (resolved && resolved.length > 0) {
        utterance.embedding = resolved;
      }
    } catch {
      /* tiers tolerate missing embeddings */
    } finally {
      clearTimeout(timer);
      utterance.embeddingPromise = undefined;
    }
  }
}

export function getTopicLabelById(
  topics: TopicState[],
  topicId: string | undefined
): string | undefined {
  if (!topicId) {
    return;
  }

  return topics.find((topic) => topic.topicId === topicId)?.label;
}

function speakerStateAlertToAlert(
  ssAlert: SpeakerStateAlert,
  utterance: Utterance
): Alert {
  return createAlert({
    category: ssAlert.category,
    severity: ssAlert.severity,
    speaker: utterance.speaker,
    triggerUtteranceId: utterance.utteranceId,
    topicId: ssAlert.topicId ?? utterance.topicId ?? "",
    title: ssAlert.message,
    message: ssAlert.surfaceReason,
    suggestion: ssAlert.suggestion,
    routing: "shared",
    confidence: ssAlert.confidence,
    triggerTier: 2,
  });
}
