import type { PreloadedContextPayload } from "../constraint/types";
import { LIVE_CLASSIFIER_MODEL } from "../env";
import { createMeetingModeLogger } from "../logger";
import type { Utterance } from "../transcript/utterances/types";
import type {
  OfflinePipelineDependencies,
  PipelineEvaluationResult,
} from "./engine-types";
import {
  applyBacklogShed,
  applyCostGates,
  applySpeakerAwareGate,
  isHighSignal,
  tier4PassesStructuralOverride,
} from "./evaluation-gates";
import { evaluateLegacyReasoning } from "./legacy-reasoning";
import { incrementCounter, recordHistogram } from "./metrics";
import { PipelineRuntime } from "./pipeline-runtime";
import { PredictivePreloader } from "./speculative/predictive-preloader";
import { SpeculativeProcessor } from "./speculative/processor";
import type { PartialUtterance } from "./speculative/types";
import { getSpeakerProcessingPriority } from "./speculative/types";
import { textMatchesTier1PricingPath } from "./tiers/tier1/tier1";
import type { Tier4DeepReasoner } from "./tiers/tier4/tier4";
import { assembleTier4Context } from "./tiers/tier4/tier4-context";
import type {
  Tier1Result,
  Tier2Classification,
  Tier2Input,
  Tier3Result,
} from "./types";

const log = createMeetingModeLogger("pipeline-engine");

// Only the historical comparison and its tests import this pipeline.
export class OfflinePipelineEngine extends PipelineRuntime {
  private readonly tier4?: Tier4DeepReasoner;
  private readonly speculativeProcessor: SpeculativeProcessor;
  private readonly predictivePreloader: PredictivePreloader;
  private readonly evaluationChains = new Map<string, Promise<unknown>>();
  private readonly evaluationDepth = new Map<string, number>();

  constructor(deps: OfflinePipelineDependencies) {
    super(deps);
    this.tier4 = deps.tier4;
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
  }

  protected override seedContext(
    sessionId: string,
    payload: PreloadedContextPayload | null
  ) {
    super.seedContext(sessionId, payload);
    if (payload) {
      this.predictivePreloader.seedFromContext(sessionId, payload);
    }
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
    this.evaluationDepth.set(
      sessionId,
      (this.evaluationDepth.get(sessionId) ?? 0) + 1
    );
    const previous = this.evaluationChains.get(sessionId) ?? Promise.resolve();
    const evaluated = previous.then(() => {
      recordHistogram(
        "pipeline.queue_wait_ms",
        performance.now() - enqueuePerf
      );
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

  async evaluateUtterance(
    utterance: Utterance,
    options: { backlogDepth?: number; queuedAtMs?: number } = {}
  ): Promise<PipelineEvaluationResult> {
    const start = performance.now();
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
          pipelineBudgetMs: performance.now() - start,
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

    const tier1Start = performance.now();
    const tier1Task = Promise.resolve(this.tier1.detect(utterance));

    const tier2Start = performance.now();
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
            recordHistogram(
              "pipeline.tier2_ms",
              performance.now() - tier2Start
            );
            return {
              ...r,
              speculativeHit: false,
            };
          });

    const recentEmbeddings = this.finalizer.getRecentEmbeddings(
      utterance.sessionId,
      10
    );
    const _tier3Start = performance.now();
    const tier3Task = Promise.resolve(
      this.tier3.evaluate(
        utterance,
        payload,
        this.commitmentManager,
        recentEmbeddings
      )
    ).then((result) => {
      recordHistogram("pipeline.tier3_ms", performance.now() - _tier3Start);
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

    const tier2Ms = performance.now() - tier2Start;
    const tier1Ms = performance.now() - tier1Start;

    this.speakerStateTracker.ingest(
      utterance.sessionId,
      utterance,
      tier2.classification
    );

    const speakerAlertsPublished =
      await this.delivery.publishSpeakerAlerts(utterance);
    if (speakerAlertsPublished > 0 && queuedAtMs !== undefined) {
      recordHistogram(
        "pipeline.utterance_to_alert_ms",
        Date.now() - queuedAtMs
      );
    }

    const _gateStart = performance.now();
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
        tier4Alerts: this.delivery.publisher,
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

    const gateMs = performance.now() - _gateStart;
    const totalMs = performance.now() - start;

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

  async evaluatePartial(partial: PartialUtterance): Promise<void> {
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

  override closeSession(sessionId: string) {
    this.evaluationChains.delete(sessionId);
    this.evaluationDepth.delete(sessionId);
    this.speculativeProcessor.closeSession(sessionId);
    this.predictivePreloader.closeSession(sessionId);
    super.closeSession(sessionId);
  }

  override closeAll() {
    this.evaluationChains.clear();
    this.evaluationDepth.clear();
    this.speculativeProcessor.closeAll();
    this.predictivePreloader.closeAll();
    super.closeAll();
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
}
