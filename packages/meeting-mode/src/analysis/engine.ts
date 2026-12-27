import { personalCategory } from "@larity/contracts/alerts";
import { directoryMatch, remoteIndex } from "@larity/contracts/speakers";
import type { Alert } from "../alerts/types";
import { createAlert } from "../alerts/types";
import type { PreloadedContextPayload } from "../constraint/types";
import { CostManager } from "../cost/manager";
import {
  EMBER_ENABLED,
  LIVE_ALERT_MODE,
  LIVE_CLASSIFIER_MODEL,
  LIVE_DECISION_MODEL,
  LIVE_PIPELINE_CONCURRENCY,
} from "../env";
import { createMeetingModeLogger } from "../logger";
import type { TopicState } from "../topic/types";
import type { Utterance } from "../transcript/utterances/types";
import type {
  CommitmentManagerAdapter,
  ConstraintManagerAdapter,
  LiveDelivery,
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
import type { ClaimReference } from "./live/claim-index";
import { LiveCommitOrder } from "./live/commit-order";
import { isTimeSensitive } from "./live/guardrails";
import type { LiveAnalysis, LiveAnalyzer } from "./live/live-analyzer";
import { LiveDecisionAnalyzer } from "./live/live-decision";
import { LiveEvaluationScheduler } from "./live/live-scheduler";
import { type LiveResult, RecoverySession } from "./live/recovery-session";
import { reviewDecision } from "./live/review-decision";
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
  Tier4Response,
} from "./types";

export type {
  PipelineEngineDependencies,
  PipelineEvaluationResult,
  Tier4AlertsPublisher,
  Tier4EvaluationSummary,
} from "./engine-types";

const log = createMeetingModeLogger("pipeline-engine");

const PERF = {
  now: () => performance.now(),
};

interface SessionPipelineState {
  contextPayload: PreloadedContextPayload | null;
  hydrated: boolean;
  knownClientMembers: Array<{ id: string; name: string }>;
  lastClassified?: Utterance;
  suggestedVoices: Set<number>;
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
  private readonly liveTier2Enricher?: PipelineEngineDependencies["liveTier2Enricher"];
  private readonly onLiveTier2Degraded?: PipelineEngineDependencies["onLiveTier2Degraded"];
  private readonly liveScheduler: LiveEvaluationScheduler;
  private readonly enrichmentScheduler: LiveEvaluationScheduler;
  private readonly meterOnly: boolean;
  private readonly analysisStore?: PipelineEngineDependencies["analysisStore"];
  private readonly recoveryDelayMs?: number;
  private readonly recoveries = new Map<string, RecoverySession>();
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
    this.liveTier2Enricher = deps.liveTier2Enricher;
    this.onLiveTier2Degraded = deps.onLiveTier2Degraded;
    this.analysisStore = deps.analysisStore;
    this.meterOnly =
      deps.liveCostPolicy === "meter" && !!this.liveAnalyzer?.grouped;
    this.recoveryDelayMs = deps.recoveryDelayMs;
    this.liveScheduler = new LiveEvaluationScheduler(
      deps.liveConcurrency ?? LIVE_PIPELINE_CONCURRENCY,
      deps.analysisStore && this.liveAnalyzer?.grouped ? 2 : 16
    );
    this.enrichmentScheduler = new LiveEvaluationScheduler(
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
    this.getAgendaItems =
      deps.getAgendaItems ??
      ((id) =>
        this.sessions.get(id)?.contextPayload?.calendarAgendaItems ?? []);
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

  private liveAdmission(turn: Utterance, correction: boolean, at: number) {
    if (correction) {
      return { priority: "correction" as const };
    }
    const payload = this.sessions.get(turn.sessionId)?.contextPayload ?? null;
    if (isTimeSensitive(turn.text, payload)) {
      return { priority: "risk" as const, deadline: at + 1000 };
    }
    return { deadline: at + 500 };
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
      const recovery = this.recoveryFor(sessionId);
      const ticket = recovery?.accept(utterance);
      const early = recovery ? this.runPreFilter(utterance) : undefined;
      if (early?.dropped) {
        const result: PipelineEvaluationResult = {
          mode: "live",
          dropped: true,
          dropReason: early.reason,
          runTier4: false,
          tier4Outcome: { invoked: false },
          latencies: {
            preFilterMs: early.preFilterMs,
            pipelineBudgetMs: PERF.now() - enqueuePerf,
          },
        };
        ticket?.finish(result);
        afterEvaluate?.(utterance, result).catch((error) =>
          log.warn({ err: error }, "Filtered result publication failed")
        );
        return;
      }
      if (early) {
        this.revisions.get(sessionId)?.claims.remember(utterance);
      }
      const onDeferred = (reason: string) => {
        incrementCounter(`pipeline.live_queue_${reason}_total`);
        ticket?.finish(undefined, reason);
      };
      const admission = ticket
        ? this.liveAdmission(utterance, ticket.priority, enqueuePerf)
        : undefined;
      const accepted = this.liveScheduler.enqueue(
        sessionId,
        async (release) => {
          recordHistogram("pipeline.queue_wait_ms", PERF.now() - enqueuePerf);
          try {
            const result = await this.evaluateLiveUtterance(
              utterance,
              queuedAtMs,
              this.liveAnalyzer?.grouped
                ? (decision) => {
                    ticket?.finish(decision);
                    release();
                  }
                : undefined,
              early,
              !!admission?.priority
            );
            ticket?.finish(result);
            await afterEvaluate?.(utterance, result);
          } catch (error) {
            ticket?.finish(undefined, "evaluation");
            log.warn(
              { err: error, utteranceId: utterance.utteranceId },
              "Live evaluation failed"
            );
          }
        },
        admission ? { ...admission, onDeferred } : undefined
      );
      if (!accepted) {
        onDeferred("overflow");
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
    this.suggestSpeaker(utterance);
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

    const speakerAlertsPublished =
      await this.publishSpeakerStateAlerts(utterance);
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
            this.sessionControllers.get(sessionId)?.abort();
            this.liveScheduler.closeSession(sessionId);
            this.enrichmentScheduler.closeSession(sessionId);
            this.recoveries.get(sessionId)?.close();
            this.recoveries.delete(sessionId);
            resolve();
          }, 3000);
        }),
      ]);
      const state = this.sessions.get(sessionId);
      if (
        state?.lastClassified &&
        !this.sessionControllers.get(sessionId)?.signal.aborted
      ) {
        const utterance = state.lastClassified;
        state.lastClassified = undefined;
        await this.publishSpeakerStateAlerts(utterance, true);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async waitForIdle(sessionId: string): Promise<void> {
    await this.liveScheduler.waitForIdle(sessionId);
    await this.enrichmentScheduler.waitForIdle(sessionId);
    await this.evaluationChains.get(sessionId);
    await this.recoveries.get(sessionId)?.idle();
  }

  private getSessionController(sessionId: string): AbortController {
    let controller = this.sessionControllers.get(sessionId);
    if (!controller) {
      controller = new AbortController();
      this.sessionControllers.set(sessionId, controller);
    }
    return controller;
  }

  private captureHistory(utterance: Utterance) {
    const { sessionId } = utterance;
    const revisions = this.revisions.get(sessionId) ?? new LiveRevisions();
    this.revisions.set(sessionId, revisions);
    const candidates =
      this.liveAnalyzer?.grouped === false
        ? []
        : revisions.claims.candidates(utterance);
    if (this.liveAnalyzer?.grouped !== false) {
      revisions.claims.remember(utterance);
    }
    // Capture history before inference; a slow request must not see later speech.
    const recentUtterances = [
      ...(this.recoveries.get(sessionId)?.history ?? []),
      ...this.finalizer.getRecentUtterancesChronological(sessionId, {
        excludeUtteranceId: utterance.utteranceId,
        limit: 48,
      }),
    ]
      .filter(
        (u) =>
          u.utteranceId !== utterance.utteranceId &&
          !revisions.superseded(u.utteranceId) &&
          u.timestamp <= utterance.timestamp
      )
      .slice(-48)
      .map((u) => {
        const text = revisions.activeText(u.utteranceId, u.text);
        return {
          ...u,
          text,
          speaker: { ...u.speaker },
          embedding: text === u.text ? u.embedding : undefined,
        };
      })
      .filter((u) => u.text);

    return { revisions, candidates, recentUtterances };
  }

  // The finalizer publishes a snapshot before the topic and embedding may
  // have arrived. Rejoin only an exact version, after the live decision.
  private withLateEnrichment(turn: Utterance): Utterance {
    if (
      !this.liveAnalyzer?.grouped ||
      (turn.topicId && turn.embedding?.length)
    ) {
      return turn;
    }
    const match = this.finalizer
      .getRecentUtterancesChronological(turn.sessionId, { limit: 48 })
      .find(
        (recent) =>
          recent.utteranceId === turn.utteranceId &&
          recent.revision === turn.revision &&
          recent.sessionId === turn.sessionId &&
          recent.text === turn.text
      );
    if (!match) {
      return turn;
    }
    return {
      ...turn,
      topicId: turn.topicId ?? match.topicId,
      embedding: turn.embedding?.length ? turn.embedding : match.embedding,
    };
  }

  private async commitRevisions(
    utterance: Utterance,
    revisions: LiveRevisions,
    changed: Iterable<string>,
    classification: Tier2Classification | null,
    signal: AbortSignal,
    fallback?: Tier2Classification
  ) {
    await this.applyRevisions(utterance, revisions, changed);
    const text = revisions.activeText(utterance.utteranceId, utterance.text);
    const partial = text !== utterance.text;
    return !text || signal.aborted
      ? 0
      : await this.commitLiveState(
          partial ? { ...utterance, text, embedding: undefined } : utterance,
          partial && classification
            ? {
                ...classification,
                extractedData: {},
                topicDelta: undefined,
                identityGuess: undefined,
              }
            : classification,
          signal,
          fallback
        );
  }

  async resumeAnalysis(sessionId: string) {
    await this.recoveryFor(sessionId)?.resume();
  }

  private recoveryFor(sessionId: string) {
    const prior = this.recoveries.get(sessionId);
    if (prior) {
      return prior;
    }
    const analyzer = this.liveAnalyzer;
    if (
      !(this.analysisStore && analyzer?.grouped && this.tier4Alerts) ||
      LIVE_ALERT_MODE === "shadow"
    ) {
      return;
    }
    const revisions = this.revisions.get(sessionId) ?? new LiveRevisions();
    this.revisions.set(sessionId, revisions);
    const signal = this.getSessionController(sessionId).signal;
    const recovery = new RecoverySession({
      store: this.analysisStore(sessionId),
      sessionId,
      signal,
      revisions,
      alerts: this.tier4Alerts,
      delayMs: this.recoveryDelayMs,
      analyze: async (turn) => {
        if (signal.aborted) {
          return;
        }
        const { candidates, recentUtterances } = this.captureHistory(turn);
        const prepared = await this.prepareLive(
          turn,
          signal,
          revisions,
          candidates,
          recentUtterances
        );
        if (!prepared?.runAnalysis || signal.aborted) {
          return;
        }
        const analysis = await reviewDecision(
          analyzer,
          prepared.context,
          prepared.input,
          signal,
          (request) => this.recordDecisionCost(sessionId, request)
        );
        return { analysis, candidates };
      },
      correct: async (turn, analysis, candidates) => {
        const changed = await this.retractCorrection(
          revisions,
          turn,
          undefined,
          analysis,
          candidates,
          [],
          signal
        );
        if (!signal.aborted) {
          await this.applyRevisions(turn, revisions, changed);
        }
      },
    });
    this.recoveries.set(sessionId, recovery);
    return recovery;
  }

  private async applyRevisions(
    utterance: Utterance,
    revisions: LiveRevisions,
    changed: Iterable<string>
  ) {
    const { sessionId } = utterance;
    for (const id of changed) {
      const revision = revisions.claims.revision(id, utterance);
      if (!revision) {
        continue;
      }
      await Promise.all([
        this.commitmentManager.reviseUtterance?.(sessionId, revision),
        this.constraintManager.reviseUtterance?.(sessionId, revision),
      ]);
    }
  }

  private async noAdditionalEvidence(
    turn: Utterance,
    recent: Utterance[],
    hydrated: Promise<void>,
    signal: AbortSignal
  ) {
    await hydrated;
    if (signal.aborted) {
      return false;
    }
    const session = this.sessions.get(turn.sessionId);
    if (!session?.hydrated) {
      return false;
    }
    const ledger = this.commitmentManager.getAll(turn.sessionId);
    if (ledger.length) {
      // A commitment outside the exact visible context still needs search.
      if (recent.reduce((n, u) => n + u.text.length, 0) > 4800) {
        return false;
      }
      const visible = new Map(recent.map((u) => [u.utteranceId, u.text]));
      if (ledger.some((c) => visible.get(c.utteranceId) !== c.statement)) {
        return false;
      }
    }
    return this.tier3.canSkipMemory(session.contextPayload, turn.text);
  }

  private async prepareLive(
    utterance: Utterance,
    signal: AbortSignal,
    revisions: LiveRevisions,
    candidates: ClaimReference[],
    recentUtterances: Utterance[]
  ) {
    const { sessionId } = utterance;
    const retrievalStart = PERF.now();
    const hydrated = this.ensureSessionHydrated(sessionId);
    const proof =
      this.liveAnalyzer?.grouped &&
      utterance.embeddingPromise &&
      !utterance.embedding?.length
        ? this.noAdditionalEvidence(
            utterance,
            recentUtterances,
            hydrated,
            signal
          )
        : undefined;
    const [, skipped, topicLabel] = await Promise.all([
      hydrated,
      this.ensureUtteranceEmbedding(utterance, 150, proof),
      this.getCurrentTopicLabel(sessionId, utterance.topicId),
    ]);
    if (signal.aborted) {
      return;
    }
    const payload = this.sessions.get(sessionId)?.contextPayload ?? null;
    const tier1 = this.tier1.detect(utterance);
    const [tier3, sessionCost] = await Promise.all([
      skipped
        ? {
            forceTier4: false,
            memoryMatches: [],
            ledgerMatches: [],
            noveltyScore: 0,
            memoryStatus: payload
              ? ("ok" as const)
              : ("not_configured" as const),
          }
        : this.tier3.evaluate(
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
      return;
    }
    // Grouped rollout tracks spend separately from evaluation eligibility.
    // Baseline and shadow retain the original per-session budget guard.
    const runAnalysis =
      this.meterOnly ||
      shouldRunLiveAnalysis(this.costManager, sessionCost, tier1, tier3);
    if (this.meterOnly && this.costManager.isWarningMode(sessionCost)) {
      incrementCounter("pipeline.live_above_legacy_warning_total");
    }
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
      grouped: this.liveAnalyzer?.grouped,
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
            c.status !== "superseded" &&
            c.status !== "contradicted" &&
            revisions.activeText(c.utteranceId, c.statement) === c.statement &&
            c.timestamp <= utterance.timestamp
        ),
      allConstraints: this.constraintManager
        .getAll(sessionId)
        .filter(
          (c) =>
            !c.utteranceId ||
            c.source === "preloaded" ||
            revisions.activeText(c.utteranceId, c.value) === c.value
        ),
      speakerStates: this.speakerStateTracker.getSummaries(sessionId),
    });
    if (context.omittedGuardrails) {
      incrementCounter(
        "pipeline.live_guardrails_omitted_total",
        context.omittedGuardrails
      );
    }
    context.revisedClaims = revisions.claims.related(
      utterance,
      recentUtterances
    );
    if (candidates.length) {
      context.correctionCandidates = candidates;
    }
    return {
      retrievalMs,
      tier1,
      tier3,
      sessionCost,
      runAnalysis,
      unknown,
      input,
      context,
    };
  }

  private suggestSpeaker({ sessionId, channel, speaker, text }: Utterance) {
    if (
      !this.onSpeakerIdentityGuessed ||
      speaker.nameDisputed ||
      channel !== 1 ||
      speaker.type !== "EXTERNAL" ||
      speaker.userId ||
      speaker.isCurrentUser ||
      speaker.confidence > 0
    ) {
      return;
    }
    const session = this.sessions.get(sessionId);
    const index = remoteIndex(speaker.speakerId);
    if (
      !session ||
      index === null ||
      speaker.diarizationIndices.length !== 1 ||
      speaker.diarizationIndices[0] !== index ||
      session.suggestedVoices.has(index)
    ) {
      return;
    }
    const match = directoryMatch(text, session.knownClientMembers);
    if (!match) {
      return;
    }
    try {
      this.onSpeakerIdentityGuessed(
        sessionId,
        String(index),
        match.id,
        match.name
      );
      session.suggestedVoices.add(index);
    } catch (error) {
      log.warn(
        { err: error, sessionId },
        "Could not publish speaker suggestion"
      );
    }
  }

  private async evaluateLiveUtterance(
    utterance: Utterance,
    queuedAtMs?: number,
    onDecision?: (result: LiveResult) => void,
    filtered?: PreFilterDecision & { preFilterMs: number },
    urgent = false
  ): Promise<PipelineEvaluationResult> {
    const start = PERF.now();
    const { sessionId } = utterance;
    const signal = this.getSessionController(sessionId).signal;
    // Run before any I/O so duplicate handling follows arrival order.
    const preFilter = filtered ?? this.runPreFilter(utterance);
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

    const { revisions, candidates, recentUtterances } =
      this.captureHistory(utterance);
    const commit = this.liveCommitOrder.begin(sessionId);
    try {
      const prepared = await this.prepareLive(
        utterance,
        signal,
        revisions,
        candidates,
        recentUtterances
      );
      if (!prepared) {
        return emptyResult();
      }
      const {
        retrievalMs,
        tier1,
        tier3,
        sessionCost,
        runAnalysis,
        unknown,
        input,
        context,
      } = prepared;
      this.suggestSpeaker(utterance);
      const analysisStart = PERF.now();
      const decision =
        runAnalysis && this.liveAnalyzer
          ? this.liveAnalyzer.analyze(context, input, signal, { urgent })
          : {
              classification: null,
              response: null,
              promptTokens: 0,
              completionTokens: 0,
            };
      const enrichment = this.startLiveEnrichment(
        runAnalysis,
        input,
        sessionId,
        signal
      );
      const analysis: LiveAnalysis = await decision;
      const analysisMs = PERF.now() - analysisStart;
      if (runAnalysis) {
        recordHistogram("pipeline.analysis_ms", analysisMs);
        this.recordDecisionCost(sessionId, analysis);
      }
      if (signal.aborted) {
        return emptyResult();
      }
      const deliveries = await this.publishLiveAlerts(
        revisions,
        utterance,
        analysis,
        queuedAtMs
      );
      const changed = await this.retractCorrection(
        revisions,
        utterance,
        recentUtterances.at(-1),
        analysis,
        candidates,
        deliveries,
        signal
      );
      const firstDelivered = deliveries.findIndex((d) => d.surfaced);
      const surfaced = firstDelivered >= 0;
      const tier4Outcome = {
        invoked: runAnalysis,
        surfaced,
        latencyMs: analysisMs,
        deliveries,
        incomplete: analysis.incomplete,
      };
      onDecision?.({ dropped: false, runTier4: runAnalysis, tier4Outcome });
      await commit.ready;
      if (signal.aborted) {
        return emptyResult();
      }
      const classification = enrichment
        ? await enrichment
        : analysis.classification;
      if (signal.aborted) {
        return emptyResult();
      }
      const enriched = this.withLateEnrichment(utterance);
      if (
        enriched.topicId &&
        !utterance.topicId &&
        deliveries.some(
          (item) => item.surfaced && item.category === "missing_clarity"
        )
      ) {
        this.speakerStateTracker.recordClarity(sessionId, enriched.topicId);
      }
      const speakerAlerts = await this.commitRevisions(
        enriched,
        revisions,
        changed,
        classification,
        signal,
        enrichment ? unknown : undefined
      );
      this.recordSpeakerAlertLatency(surfaced, speakerAlerts, queuedAtMs);

      return {
        mode: "live",
        dropped: false,
        runTier4: runAnalysis,
        sessionCost,
        tier1,
        tier2: classification ?? unknown,
        tier3,
        tier4Response:
          analysis.responses?.[firstDelivered] ?? analysis.response,
        tier4Outcome,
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

  private recordDecisionCost(sessionId: string, analysis: LiveAnalysis) {
    incrementCounter("pipeline.live_decision_requests_total");
    if (analysis.incomplete) {
      incrementCounter("pipeline.live_decision_incomplete_total");
    }
    if (analysis.promptTokens || analysis.completionTokens) {
      incrementCounter(
        "pipeline.live_decision_input_tokens_total",
        analysis.promptTokens
      );
      incrementCounter(
        "pipeline.live_decision_output_tokens_total",
        analysis.completionTokens
      );
      if (!EMBER_ENABLED) {
        incrementCounter(
          "pipeline.tier4_gemini_input_tokens_total",
          analysis.promptTokens
        );
        incrementCounter(
          "pipeline.tier4_gemini_output_tokens_total",
          analysis.completionTokens
        );
      }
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

  private recordSpeakerAlertLatency(
    surfaced: boolean,
    count: number,
    queuedAtMs?: number
  ): void {
    if (!surfaced && count && queuedAtMs !== undefined) {
      recordHistogram(
        "pipeline.utterance_to_alert_ms",
        Date.now() - queuedAtMs
      );
    }
  }

  private startLiveEnrichment(
    run: boolean,
    input: Tier2Input,
    sessionId: string,
    signal: AbortSignal
  ): Promise<Tier2Classification | null> | undefined {
    if (!(run && this.liveAnalyzer?.requiresClassification)) {
      return;
    }
    const { promise, resolve } =
      Promise.withResolvers<Tier2Classification | null>();
    const degraded = () => {
      if (!signal.aborted) {
        incrementCounter("pipeline.live_enrichment_unavailable_total");
        this.onLiveTier2Degraded?.(sessionId).catch((error) =>
          log.warn({ err: error }, "Enrichment warning publication failed")
        );
      }
      resolve(null);
    };
    const accepted = this.enrichmentScheduler.enqueue(
      sessionId,
      async () => {
        try {
          resolve(
            signal.aborted
              ? null
              : await this.classifyLive(input, sessionId, signal)
          );
        } catch (error) {
          log.warn({ err: error }, "Live classification failed");
          degraded();
        }
      },
      { onDeferred: degraded }
    );
    if (!accepted) {
      degraded();
    }
    return promise;
  }

  private classifyLive(
    input: Tier2Input,
    sessionId: string,
    signal: AbortSignal
  ) {
    if (this.liveTier2Enricher) {
      return this.liveTier2Enricher.enrich(input, signal).then((outcome) => {
        for (const usage of outcome.usage) {
          incrementCounter(
            `pipeline.${usage.source}_input_tokens_total`,
            usage.promptTokens
          );
          incrementCounter(
            `pipeline.${usage.source}_output_tokens_total`,
            usage.completionTokens
          );
          this.costManager
            .recordCost(
              sessionId,
              usage.promptTokens,
              usage.completionTokens,
              usage.model
            )
            .catch((error) =>
              log.warn({ err: error }, "Enrichment cost recording failed")
            );
        }
        if (
          !signal.aborted &&
          (outcome.labelsOnly || !outcome.classification)
        ) {
          this.onLiveTier2Degraded?.(sessionId).catch((error) =>
            log.warn({ err: error }, "Enrichment warning publication failed")
          );
        }
        return outcome.classification;
      });
    }
    return this.tier2.classify(input, sessionId).then((outcome) => {
      incrementCounter("pipeline.live_classifier_requests_total");
      if (outcome.isFallback) {
        incrementCounter("pipeline.live_classifier_degraded_total");
      }
      incrementCounter(
        "pipeline.live_classifier_input_tokens_total",
        outcome.promptTokens ?? 0
      );
      incrementCounter(
        "pipeline.live_classifier_output_tokens_total",
        outcome.completionTokens ?? 0
      );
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
    analysis: LiveAnalysis,
    candidates: ClaimReference[],
    deliveries: LiveDelivery[],
    signal: AbortSignal
  ) {
    const changed = new Set<string>();
    const pub = this.tier4Alerts;
    if (
      !pub?.retract ||
      LIVE_ALERT_MODE === "shadow" ||
      signal.aborted ||
      analysis.incomplete ||
      deliveries.some((d) => !d.surfaced)
    ) {
      return changed;
    }
    const failure = (error: unknown) => {
      revisions.withdrawalFailed(utterance.utteranceId);
      incrementCounter("pipeline.live_retract_failed_total");
      log.warn({ err: error }, "Live retraction failed");
    };
    if (
      prior &&
      analysis.correctedUtteranceId === prior.utteranceId &&
      replaces(utterance, prior)
    ) {
      await revisions.retract(pub, prior).catch(failure);
      changed.add(prior.utteranceId);
    }
    for (const target of analysis.corrections ?? []) {
      if (!candidates.includes(target)) {
        continue;
      }
      await revisions.correct(pub, utterance.sessionId, target).catch(failure);
      if (revisions.claims.retired(target.utteranceId, target.claimIndex)) {
        revisions.noteCorrection(utterance, target);
        changed.add(target.utteranceId);
      }
    }
    return changed;
  }
  private publishLiveAlerts(
    revisions: LiveRevisions,
    utterance: Utterance,
    analysis: LiveAnalysis,
    queuedAtMs?: number
  ) {
    const risks =
      analysis.responses ?? (analysis.response ? [analysis.response] : []);
    return Promise.all(
      risks.map((risk) =>
        this.publishLiveAlert(revisions, utterance, risk, queuedAtMs)
      )
    );
  }

  private async publishLiveAlert(
    revisions: LiveRevisions,
    utterance: Utterance,
    response: Tier4Response,
    queuedAtMs?: number
  ): Promise<LiveDelivery> {
    const delivery: LiveDelivery = {
      category: response.alertType,
      claimIndex: response.claimIndex,
      surfaced: false,
    };
    if (!this.tier4Alerts || LIVE_ALERT_MODE === "shadow") {
      return delivery;
    }
    const alert = buildAlertFromTier4Response({
      response,
      triggerUtteranceId: utterance.utteranceId,
      speaker: utterance.speaker,
      topicId: response.clarityTopicId ?? utterance.topicId,
    });
    if (!alert) {
      return delivery;
    }
    try {
      if (
        !(await revisions.publish(this.tier4Alerts, utterance.sessionId, alert))
      ) {
        return delivery;
      }
      if (queuedAtMs !== undefined) {
        recordHistogram(
          "pipeline.utterance_to_alert_ms",
          Date.now() - queuedAtMs
        );
      }
      if (response.alertType === "missing_clarity" && alert.topicId) {
        this.speakerStateTracker.recordClarity(
          utterance.sessionId,
          alert.topicId
        );
      }
      return { ...delivery, surfaced: true, alertId: alert.id };
    } catch (error) {
      delivery.failed = true;
      incrementCounter("pipeline.live_publish_failed_total");
      log.warn({ err: error }, "Live alert publication failed");
      return delivery;
    }
  }

  private async commitLiveState(
    utterance: Utterance,
    classification: Tier2Classification | null,
    signal: AbortSignal,
    fallback?: Tier2Classification
  ): Promise<number> {
    await this.constraintManager.processUtterance(utterance).catch((error) => {
      log.warn({ err: error }, "Live constraint update failed");
    });
    if (classification && !signal.aborted) {
      await this.applyTier2SideEffects(utterance, classification, signal);
    }
    const speakerClassification = classification ?? fallback;
    if (!speakerClassification || signal.aborted) {
      return 0;
    }
    this.speakerStateTracker.ingest(
      utterance.sessionId,
      utterance,
      speakerClassification
    );
    const session = this.sessions.get(utterance.sessionId);
    if (session) {
      session.lastClassified = utterance;
    }
    return this.publishSpeakerStateAlerts(utterance);
  }

  async evaluatePartial(partial: PartialUtterance): Promise<void> {
    if (this.liveAnalyzer) {
      if (EMBER_ENABLED) {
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
    isMeetingEnd = false
  ): Promise<number> {
    const alerts = this.speakerStateTracker.checkAlerts(
      utterance.sessionId,
      utterance,
      this.getTopics(utterance.sessionId),
      this.getAgendaItems(utterance.sessionId),
      isMeetingEnd
    );

    if (
      alerts.length === 0 ||
      !this.tier4Alerts ||
      LIVE_ALERT_MODE === "shadow"
    ) {
      return 0;
    }

    const publisher = this.tier4Alerts;

    let published = 0;
    await Promise.all(
      alerts.map(async (ssAlert) => {
        try {
          const alert = speakerStateAlertToAlert(ssAlert, utterance);
          if (!alert) {
            return;
          }
          await publisher.publish(utterance.sessionId, alert);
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
    this.sessionControllers.get(sessionId)?.abort();
    this.sessionControllers.delete(sessionId);
    this.hydrationTasks.delete(sessionId);
    this.liveScheduler.closeSession(sessionId);
    this.enrichmentScheduler.closeSession(sessionId);
    this.recoveries.get(sessionId)?.close();
    this.recoveries.delete(sessionId);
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
    this.sessionControllers.clear();
    this.hydrationTasks.clear();
    for (const revision of this.revisions.values()) {
      revision.close();
    }
    this.revisions.clear();
    this.liveScheduler.closeAll();
    this.enrichmentScheduler.closeAll();
    for (const recovery of this.recoveries.values()) {
      recovery.close();
    }
    this.recoveries.clear();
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
      suggestedVoices: new Set(),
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
    budgetMs?: number,
    proof?: Promise<boolean>
  ): Promise<true | undefined> {
    if (utterance.embedding && utterance.embedding.length > 0) {
      return;
    }
    if (!utterance.embeddingPromise) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const pending = utterance.embeddingPromise;
      const resolved = budgetMs
        ? await Promise.race([
            pending,
            ...(proof
              ? [
                  proof.then(
                    (skip) => (skip ? null : pending),
                    () => pending
                  ),
                ]
              : []),
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => {
                incrementCounter("pipeline.embedding_deadline_total");
                resolve(undefined);
              }, budgetMs);
            }),
          ])
        : await pending;
      if (resolved === null) {
        incrementCounter("pipeline.embedding_not_needed_total");
        return true;
      }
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
): Alert | null {
  const personal = personalCategory(ssAlert.category);
  const { speaker } = utterance;
  if (
    personal &&
    (!speaker.userId || speaker.type !== "TEAM" || !(speaker.confidence > 0))
  ) {
    return null;
  }
  return createAlert({
    category: ssAlert.category,
    severity: ssAlert.severity,
    speaker: utterance.speaker,
    triggerUtteranceId: utterance.utteranceId,
    topicId: ssAlert.topicId ?? utterance.topicId ?? "",
    title: ssAlert.message,
    message: ssAlert.surfaceReason,
    suggestion: ssAlert.suggestion,
    routing: personal ? "personal" : "shared",
    targetUserId: personal ? speaker.userId : undefined,
    confidence: ssAlert.confidence,
    triggerTier: 2,
  });
}
