import { beginReplayDecision } from "@larity/stt/replay";
import { EMBER_ENABLED, LIVE_PIPELINE_CONCURRENCY } from "../env";
import { createMeetingModeLogger } from "../logger";
import type { TopicState } from "../topic/types";
import type { Utterance } from "../transcript/utterances/types";
import type {
  PipelineEngineDependencies,
  PipelineEvaluationResult,
} from "./engine-types";
import { shouldRunLiveAnalysis } from "./evaluation-gates";
import { ClaimIndex, type ClaimReference } from "./live/claim-index";
import { LiveCommitOrder } from "./live/commit-order";
import { recordSpeakerAlertLatency } from "./live/delivery";
import { LiveEnrichment } from "./live/enrichment";
import {
  activeCommitments,
  activeConstraints,
  comparisonCheck,
  directCommitments,
  recheckComparisons,
  withEvidenceCoverage,
} from "./live/evidence";
import { isTimeSensitive } from "./live/guardrails";
import type { LiveAnalysis, LiveAnalyzer } from "./live/live-analyzer";
import { LiveDecisionAnalyzer } from "./live/live-decision";
import { LiveEvaluationScheduler } from "./live/live-scheduler";
import { type LiveResult, RecoverySession } from "./live/recovery-session";
import { reviewDecision } from "./live/review-decision";
import { LiveRevisions } from "./live/revisions";
import { recordDecisionCost } from "./live/usage";
import { incrementCounter, recordHistogram } from "./metrics";
import { PipelineRuntime } from "./pipeline-runtime";
import type { PreFilterDecision } from "./pre-filter";
import type { PartialUtterance } from "./speculative/types";
import { assembleTier4Context } from "./tiers/tier4/tier4-context";
import type { Tier2Classification, Tier2Input, Tier4Context } from "./types";

export type {
  PipelineEngineDependencies,
  PipelineEvaluationResult,
  Tier4AlertsPublisher,
  Tier4EvaluationSummary,
} from "./engine-types";

const log = createMeetingModeLogger("pipeline-engine");

export class MeetingPipelineEngine extends PipelineRuntime {
  private readonly liveAnalyzer: LiveAnalyzer;
  private readonly enrichment: LiveEnrichment;
  private readonly liveScheduler: LiveEvaluationScheduler;
  private readonly meterOnly: boolean;
  private readonly analysisStore?: PipelineEngineDependencies["analysisStore"];
  private readonly recoveryDelayMs?: number;
  private readonly recoveries = new Map<string, RecoverySession>();
  private readonly revisions = new Map<string, LiveRevisions>();
  private readonly liveCommitOrder = new LiveCommitOrder();

  constructor(deps: PipelineEngineDependencies) {
    super(deps);
    this.liveAnalyzer = deps.liveAnalyzer ?? new LiveDecisionAnalyzer();
    this.analysisStore = deps.analysisStore;
    this.meterOnly =
      deps.liveCostPolicy === "meter" && !!this.liveAnalyzer.grouped;
    this.recoveryDelayMs = deps.recoveryDelayMs;
    this.liveScheduler = new LiveEvaluationScheduler(
      deps.liveConcurrency ?? LIVE_PIPELINE_CONCURRENCY,
      deps.analysisStore && this.liveAnalyzer.grouped ? 2 : 16
    );
    this.enrichment = new LiveEnrichment({
      concurrency: deps.liveConcurrency ?? LIVE_PIPELINE_CONCURRENCY,
      costs: this.costManager,
      classifier: this.tier2,
      grouped: this.liveAnalyzer.grouped,
      enricher: deps.liveTier2Enricher,
      onDegraded: deps.onLiveTier2Degraded,
    });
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
    const enqueuePerf = performance.now();
    const queuedAtMs = Date.now();
    const recovery = this.recoveryFor(sessionId);
    const ticket = recovery?.accept(utterance);
    const early = recovery ? this.runPreFilter(utterance) : undefined;
    if (early?.dropped && early.reason !== "acknowledgement") {
      const result: PipelineEvaluationResult = {
        mode: "live",
        dropped: true,
        dropReason: early.reason,
        runTier4: false,
        tier4Outcome: { invoked: false },
        latencies: {
          preFilterMs: early.preFilterMs,
          pipelineBudgetMs: performance.now() - enqueuePerf,
        },
      };
      ticket?.finish(result);
      afterEvaluate?.(utterance, result).catch((error) =>
        log.warn({ err: error }, "Filtered result publication failed")
      );
      return;
    }
    if (early && !early.dropped) {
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
        const queueMs = performance.now() - enqueuePerf;
        recordHistogram("pipeline.queue_wait_ms", queueMs);
        try {
          const result = await this.evaluateLiveUtterance(
            utterance,
            queuedAtMs,
            this.liveAnalyzer.grouped
              ? (decision) => {
                  ticket?.finish(decision);
                  release();
                }
              : undefined,
            early,
            admission?.priority ? enqueuePerf + 500 : undefined
          );
          result.latencies.queueMs = queueMs;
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
  }

  evaluateUtterance(
    utterance: Utterance,
    options: { queuedAtMs?: number } = {}
  ): Promise<PipelineEvaluationResult> {
    return this.evaluateLiveUtterance(utterance, options.queuedAtMs);
  }

  async drain(sessionId: string) {
    const controller = this.getSessionController(sessionId);
    const { signal } = controller;
    if (signal.aborted) {
      return;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    const stopped = () => resolve();
    signal.addEventListener("abort", stopped, { once: true });
    // Provider timeouts still bound each request. Leave room for evidence
    // assembly and viewer receipts when an utterance arrives on the audio tail.
    const drainMs = Math.max(3000, (this.liveAnalyzer.timeoutMs ?? 0) + 1500);
    const timer = setTimeout(() => {
      if (this.sessionControllers.get(sessionId) !== controller) {
        return;
      }
      incrementCounter("pipeline.drain_timeout_total");
      controller.abort();
      this.liveScheduler.closeSession(sessionId);
      this.enrichment.scheduler.closeSession(sessionId);
      this.recoveries.get(sessionId)?.close();
      this.recoveries.delete(sessionId);
    }, drainMs);
    try {
      await Promise.race([this.finishSignals(sessionId, signal), promise]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stopped);
    }
  }

  private async finishSignals(sessionId: string, signal: AbortSignal) {
    const recovery = this.recoveries.get(sessionId);
    recovery?.beginDrain();
    const signals = recovery?.signals;
    await this.waitForIdle(sessionId);
    const state = this.sessions.get(sessionId);
    if (state?.lastClassified && !signal.aborted) {
      const utterance = state.lastClassified;
      state.lastClassified = undefined;
      await this.delivery.publishSpeakerAlerts(utterance, true, {
        signal,
        signals,
      });
    }
    await signals?.flush();
    signals?.report();
  }

  async waitForIdle(sessionId: string): Promise<void> {
    const recovery = this.recoveries.get(sessionId);
    await this.liveScheduler.waitForIdle(sessionId);
    await this.enrichment.scheduler.waitForIdle(sessionId);
    await recovery?.idle();
  }

  private revisionsFor(sessionId: string) {
    let revisions = this.revisions.get(sessionId);
    if (!revisions) {
      const claims = new ClaimIndex((speaker) =>
        this.finalizer.speakerForAnalysis?.({ sessionId, speaker })
      );
      revisions = new LiveRevisions(claims);
      this.revisions.set(sessionId, revisions);
    }
    return revisions;
  }

  private captureHistory(utterance: Utterance) {
    const { sessionId } = utterance;
    const revisions = this.revisionsFor(sessionId);
    const candidates =
      this.liveAnalyzer.grouped === false
        ? []
        : revisions.claims.candidates(utterance);
    if (this.liveAnalyzer.grouped !== false) {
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
          speaker: {
            ...u.speaker,
            diarizationIndices: [...u.speaker.diarizationIndices],
          },
          embedding: text === u.text ? u.embedding : undefined,
        };
      })
      .filter((u) => u.text);

    return { revisions, candidates, recentUtterances };
  }

  // A role correction can be republished while reasoning or classification
  // is pending. Never route or attribute a new result to the revoked account.
  private currentSpeaker(turn: Utterance): Utterance {
    if (!turn.revision || turn.speaker.isCurrentUser) {
      return turn;
    }
    const checked = this.finalizer.speakerForAnalysis?.(turn);
    if (checked) {
      return checked === turn.speaker ? turn : { ...turn, speaker: checked };
    }
    const current = this.finalizer
      .getRecentUtterancesChronological(turn.sessionId, { limit: 120 })
      .find(
        (u) =>
          u.utteranceId === turn.utteranceId &&
          u.sessionId === turn.sessionId &&
          u.text === turn.text &&
          (u.revision ?? 0) > (turn.revision ?? 0)
      );
    return current && !current.speaker.userId
      ? { ...turn, speaker: current.speaker }
      : turn;
  }

  // The finalizer publishes a snapshot before the topic and embedding may
  // have arrived. Rejoin only an exact version, after the live decision.
  private withLateEnrichment(turn: Utterance): Utterance {
    if (
      !this.liveAnalyzer.grouped ||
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

  async resumeRevisedTurn(turn: Utterance) {
    await this.recoveryFor(turn.sessionId)?.resumeRevisedTurn(turn);
  }

  async resumeAnalysis(sessionId: string) {
    await this.recoveryFor(sessionId)?.resume();
  }

  private evidenceCheck(
    context: Tier4Context,
    revisions: LiveRevisions,
    liveTrigger?: Utterance
  ) {
    const id = context.sessionId;
    return comparisonCheck(context, revisions, {
      liveTrigger,
      latest: () =>
        this.finalizer.getRecentUtterancesChronological(id, { limit: 120 }),
      resolve: (u) => this.currentSpeaker(u),
      speaker: (speaker) =>
        this.finalizer.speakerForAnalysis?.({ sessionId: id, speaker }) ??
        speaker,
      commitments: () => this.commitmentManager.getAll(id),
      constraints: () => this.constraintManager.getAll(id),
    });
  }

  private recoveryFor(sessionId: string) {
    const prior = this.recoveries.get(sessionId);
    if (prior) {
      return prior;
    }
    const analyzer = this.liveAnalyzer;
    const alerts = this.delivery.publisher;
    if (!(this.analysisStore && analyzer.grouped && alerts)) {
      return;
    }
    const revisions = this.revisionsFor(sessionId);
    const signal = this.getSessionController(sessionId).signal;
    const recovery = new RecoverySession({
      store: this.analysisStore(sessionId),
      currentSpeaker: (turn) => this.currentSpeaker(turn).speaker,
      restoreSignal: (key) =>
        this.speakerStateTracker.restoreAlert(sessionId, key),
      sessionId,
      signal,
      revisions,
      alerts,
      delayMs: this.recoveryDelayMs,
      cooldownMs: () => analyzer.cooldownMs?.(sessionId) ?? 0,
      analyze: async (pending, retryClaims, reviewProgress) => {
        const turn = this.currentSpeaker(pending);
        if (signal.aborted) {
          return;
        }
        const { candidates, recentUtterances } = this.captureHistory(turn);
        const prepared = await this.prepareLive(
          turn,
          signal,
          revisions,
          candidates,
          recentUtterances,
          750
        );
        if (!prepared?.runAnalysis || signal.aborted) {
          return;
        }
        if (retryClaims) {
          prepared.context.retryClaims = [
            ...new Set(retryClaims.map((r) => r.claimIndex)),
          ];
          prepared.context.correctionCandidates = undefined;
        }
        const check = this.evidenceCheck(prepared.context, revisions);
        const analysis = await reviewDecision(
          analyzer,
          prepared.context,
          prepared.input,
          signal,
          (request) => recordDecisionCost(this.costManager, sessionId, request),
          reviewProgress
        );
        return {
          analysis,
          check,
          candidates,
        };
      },
      correct: async (turn, analysis, candidates, check) => {
        const { changed, incomplete } = await this.delivery.retractCorrection({
          revisions,
          currentTurn: () => this.currentSpeaker(turn),
          isCurrent: () => check(turn, undefined, analysis.corrections),
          analysis,
          candidates,
          signal,
        });
        if (!signal.aborted) {
          await this.applyRevisions(turn, revisions, changed);
        }
        if (incomplete) {
          throw new Error("Stale recovery correction");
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

  private async completeEvidence(
    turn: Utterance,
    recent: Utterance[],
    revisions: LiveRevisions,
    hydrated: Promise<void>,
    signal: AbortSignal
  ) {
    await hydrated;
    const session = this.sessions.get(turn.sessionId);
    if (signal.aborted || !session?.hydrated) {
      return false;
    }
    const active = activeCommitments(
      this.commitmentManager.getAll(turn.sessionId),
      turn,
      revisions
    );
    const direct = directCommitments(active, recent, turn.text);
    return (
      direct.complete &&
      this.tier3.canSkipMemory(session.contextPayload, turn.text)
    );
  }

  private async prepareLive(
    utterance: Utterance,
    signal: AbortSignal,
    revisions: LiveRevisions,
    candidates: ClaimReference[],
    recentUtterances: Utterance[],
    evidenceBudgetMs = 150
  ) {
    const { sessionId } = utterance;
    const retrievalStart = performance.now();
    const retrievalSignal = this.liveAnalyzer.grouped
      ? AbortSignal.any([signal, AbortSignal.timeout(evidenceBudgetMs)])
      : signal;
    const hydrated = this.ensureSessionHydrated(sessionId);
    const proof =
      this.liveAnalyzer.grouped &&
      utterance.embeddingPromise &&
      !utterance.embedding?.length
        ? this.completeEvidence(
            utterance,
            recentUtterances,
            revisions,
            hydrated,
            signal
          )
        : undefined;
    const [, skipped, topicLabel] = await Promise.all([
      hydrated,
      this.ensureUtteranceEmbedding(utterance, evidenceBudgetMs, proof),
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
              .slice(-10),
            retrievalSignal
          ),
      this.costManager.getSessionCost(sessionId),
    ]);
    const retrievalMs = performance.now() - retrievalStart;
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
    const allCommitments = activeCommitments(
      this.commitmentManager.getAll(sessionId),
      utterance,
      revisions
    );
    const context = assembleTier4Context({
      grouped: this.liveAnalyzer.grouped,
      utterance,
      topicSummary: topicLabel ?? "",
      tier1,
      tier2: unknown,
      tier3,
      payload,
      recentUtterances,
      allCommitments,
      allConstraints: activeConstraints(
        this.constraintManager.getAll(sessionId),
        utterance,
        recentUtterances,
        revisions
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

  private async evaluateLiveUtterance(
    utterance: Utterance,
    queuedAtMs?: number,
    onDecision?: (result: LiveResult) => void,
    filtered?: PreFilterDecision & { preFilterMs: number },
    cooldownWaitUntil?: number
  ): Promise<PipelineEvaluationResult> {
    const start = performance.now();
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
        pipelineBudgetMs: performance.now() - start,
      },
    });
    if (preFilter.dropped) {
      await this.recordFilteredTurn(
        utterance,
        preFilter.reason,
        signal,
        queuedAtMs
      );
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
      const analysisStart = performance.now();
      // Echo replacement can update the original turn in place during inference.
      const trigger = {
        ...utterance,
        speaker: {
          ...utterance.speaker,
          diarizationIndices: [...utterance.speaker.diarizationIndices],
        },
      };
      const check = this.evidenceCheck(context, revisions, utterance);
      const finishReplay = beginReplayDecision(runAnalysis, utterance);
      const decision = runAnalysis
        ? this.liveAnalyzer.analyze(context, input, signal, {
            urgent: cooldownWaitUntil !== undefined,
            cooldownWaitUntil,
          })
        : {
            classification: null,
            response: null,
            promptTokens: 0,
            completionTokens: 0,
          };
      const enrichmentStart = performance.now();
      let tier2Ms: number | undefined;
      let classifierTrace: PipelineEvaluationResult["classifierTrace"];
      const enrichment =
        runAnalysis && this.liveAnalyzer.requiresClassification
          ? this.enrichment.start(input, sessionId, signal).then((value) => {
              tier2Ms = performance.now() - enrichmentStart;
              classifierTrace = value.classifier;
              return value.classification;
            })
          : undefined;
      const answered: LiveAnalysis = await decision;
      const raw = withEvidenceCoverage(
        answered,
        context,
        this.liveAnalyzer.grouped === true
      );
      finishReplay?.();
      const analysisMs = performance.now() - analysisStart;
      let tokens: { input: number; output: number } | undefined;
      if (runAnalysis) {
        tokens = {
          input: raw.promptTokens,
          output: raw.completionTokens,
        };
        recordHistogram("pipeline.analysis_ms", analysisMs);
        recordDecisionCost(this.costManager, sessionId, raw);
      }
      if (signal.aborted) {
        return emptyResult();
      }
      const deliveryStart = performance.now();
      const analysis = recheckComparisons(raw, trigger, check);
      const current = this.currentSpeaker(utterance);
      const deliveries = await this.delivery.publishRisks(
        revisions,
        current,
        analysis,
        queuedAtMs
      );
      const { changed, incomplete } = await this.delivery.retractCorrection({
        revisions,
        currentTurn: () => this.currentSpeaker(utterance),
        isCurrent: () => check(trigger, undefined, analysis.corrections),
        prior: recentUtterances.at(-1),
        analysis,
        candidates,
        deliveries,
        signal,
      });
      const deliveryMs = performance.now() - deliveryStart;
      const firstDelivered = deliveries.findIndex((d) => d.surfaced);
      const surfaced = firstDelivered >= 0;
      const tier4Outcome = {
        invoked: runAnalysis,
        surfaced,
        latencyMs: analysisMs,
        tokens,
        deliveries,
        decisionTrace: analysis.decisionTrace,
        followUpTrace: analysis.followUpTrace,
        incomplete,
      };
      onDecision?.({
        dropped: false,
        runTier4: runAnalysis,
        tier4Outcome,
        retryClaims: analysis.retryClaims,
      });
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
      const enriched = this.withLateEnrichment(this.currentSpeaker(utterance));
      if (
        enriched.topicId &&
        !utterance.topicId &&
        deliveries.some(
          (item, index) =>
            item.surfaced &&
            item.category === "missing_clarity" &&
            !(analysis.responses?.[index] ?? analysis.response)?.clarityTopicId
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
      recordSpeakerAlertLatency(surfaced, speakerAlerts, queuedAtMs);

      return {
        mode: "live",
        dropped: false,
        runTier4: runAnalysis,
        sessionCost,
        tier1,
        tier2: classification ?? unknown,
        classifierTrace,
        tier3,
        tier4Response:
          analysis.responses?.[firstDelivered] ?? analysis.response,
        tier4Outcome,
        latencies: {
          preFilterMs: preFilter.preFilterMs,
          retrievalMs,
          analysisMs,
          decisionRequestMs: raw.timing?.requestMs,
          validationMs: raw.timing?.validationMs,
          tier2Ms,
          deliveryMs: deliveries.length || changed ? deliveryMs : undefined,
          tier4Ms: runAnalysis ? analysisMs : undefined,
          pipelineBudgetMs: performance.now() - start,
        },
      };
    } finally {
      commit.release();
    }
  }

  private async recordFilteredTurn(
    utterance: Utterance,
    reason: PreFilterDecision["reason"],
    signal: AbortSignal,
    queuedAtMs?: number
  ) {
    if (reason !== "acknowledgement") {
      return;
    }
    const { sessionId } = utterance;
    const commit = this.liveCommitOrder.begin(sessionId);
    try {
      await commit.ready;
      if (signal.aborted) {
        return;
      }
      const current = this.currentSpeaker(utterance);
      this.speakerStateTracker.ingest(sessionId, current);
      const count = await this.delivery.publishSpeakerAlerts(current, false, {
        engagementOnly: true,
        signal,
        signals: this.recoveries.get(sessionId)?.signals,
      });
      recordSpeakerAlertLatency(false, count, queuedAtMs);
    } finally {
      commit.release();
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
    return this.delivery.publishSpeakerAlerts(utterance, false, {
      signal,
      signals: this.recoveries.get(utterance.sessionId)?.signals,
    });
  }

  async evaluatePartial(partial: PartialUtterance): Promise<void> {
    if (EMBER_ENABLED) {
      await this.ensureSessionHydrated(partial.sessionId);
    }
  }

  override closeSession(sessionId: string) {
    this.sessionControllers.get(sessionId)?.abort();
    this.liveScheduler.closeSession(sessionId);
    this.enrichment.scheduler.closeSession(sessionId);
    this.recoveries.get(sessionId)?.close();
    this.recoveries.delete(sessionId);
    this.revisions.get(sessionId)?.close();
    this.revisions.delete(sessionId);
    this.liveCommitOrder.closeSession(sessionId);
    super.closeSession(sessionId);
  }

  override closeAll() {
    super.closeAll();
    for (const revision of this.revisions.values()) {
      revision.close();
    }
    this.revisions.clear();
    this.liveScheduler.closeAll();
    this.enrichment.scheduler.closeAll();
    for (const recovery of this.recoveries.values()) {
      recovery.close();
    }
    this.recoveries.clear();
    this.liveCommitOrder.closeAll();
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
