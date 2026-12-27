import type { CostManager } from "../../cost/manager";
import { LIVE_CLASSIFIER_MODEL } from "../../env";
import { createMeetingModeLogger } from "../../logger";
import { incrementCounter } from "../metrics";
import type { Tier2Classifier } from "../tiers/tier2/tier2";
import type { Tier2Classification, Tier2Input, Tier2Outcome } from "../types";
import { LiveEvaluationScheduler } from "./live-scheduler";
import type { LiveTier2Enricher } from "./tier2-enrichment";
import { recordUsage } from "./usage";

const log = createMeetingModeLogger("live-enrichment");

export interface ClassifierTrace {
  queueMs: number;
  status: "ok" | NonNullable<Tier2Outcome["failure"]>;
  tokens: { input: number; output: number } | null;
}

interface EnrichmentResult {
  classification: Tier2Classification | null;
  classifier?: ClassifierTrace;
}

interface Options {
  classifier: Tier2Classifier;
  concurrency: number;
  costs: CostManager;
  enricher?: LiveTier2Enricher;
  grouped?: boolean;
  onDegraded?: (sessionId: string) => Promise<void>;
}

// Separate admission prevents slow extraction from holding a live decision slot.
// Every admitted, deferred or closed job settles the ordered commit waiting on it.
export class LiveEnrichment {
  readonly scheduler: LiveEvaluationScheduler;
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
    this.scheduler = new LiveEvaluationScheduler(options.concurrency);
  }

  start(input: Tier2Input, sessionId: string, signal: AbortSignal) {
    const queuedAt = performance.now();
    const { promise, resolve } = Promise.withResolvers<EnrichmentResult>();
    const degraded = () => {
      if (!signal.aborted) {
        incrementCounter("pipeline.live_enrichment_unavailable_total");
        this.warn(sessionId);
      }
      resolve({ classification: null });
    };
    const accepted = this.scheduler.enqueue(
      sessionId,
      async () => {
        try {
          resolve(
            signal.aborted
              ? { classification: null }
              : await this.classify(
                  input,
                  sessionId,
                  signal,
                  performance.now() - queuedAt
                )
          );
        } catch {
          log.warn("Live classification failed");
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

  private async warn(sessionId: string) {
    try {
      await this.options.onDegraded?.(sessionId);
    } catch (error) {
      log.warn({ err: error }, "Enrichment warning publication failed");
    }
  }

  private async classify(
    input: Tier2Input,
    sessionId: string,
    signal: AbortSignal,
    queueMs: number
  ): Promise<EnrichmentResult> {
    const { enricher, classifier, costs } = this.options;
    if (enricher) {
      const outcome = await enricher.enrich(input, signal);
      for (const usage of outcome.usage) {
        recordUsage(costs, sessionId, usage);
      }
      if (!signal.aborted && (outcome.labelsOnly || !outcome.classification)) {
        this.warn(sessionId);
      }
      return { classification: outcome.classification };
    }
    const outcome = await classifier.classify(input, sessionId);
    incrementCounter("pipeline.live_classifier_requests_total");
    if (outcome.isFallback) {
      incrementCounter("pipeline.live_classifier_degraded_total");
    }
    const inputTokens = outcome.promptTokens ?? 0;
    const outputTokens = outcome.completionTokens ?? 0;
    const tokens =
      inputTokens > 0 && outcome.completionTokens !== undefined
        ? { input: inputTokens, output: outputTokens }
        : null;
    incrementCounter(
      "pipeline.live_classifier_unmetered_total",
      tokens ? 0 : 1
    );
    recordUsage(costs, sessionId, {
      source: "live_classifier",
      model: LIVE_CLASSIFIER_MODEL,
      promptTokens: inputTokens,
      completionTokens: outputTokens,
    });
    return {
      classification: outcome.classification,
      classifier: this.options.grouped
        ? { queueMs, status: outcome.failure ?? "ok", tokens }
        : undefined,
    };
  }
}
