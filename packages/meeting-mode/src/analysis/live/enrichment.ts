import type { CostManager } from "../../cost/manager";
import { LIVE_CLASSIFIER_MODEL } from "../../env";
import { createMeetingModeLogger } from "../../logger";
import { incrementCounter } from "../metrics";
import type { Tier2Classifier } from "../tiers/tier2/tier2";
import type { Tier2Classification, Tier2Input } from "../types";
import { LiveEvaluationScheduler } from "./live-scheduler";
import type { LiveTier2Enricher } from "./tier2-enrichment";
import { recordUsage } from "./usage";

const log = createMeetingModeLogger("live-enrichment");

interface Options {
  classifier: Tier2Classifier;
  concurrency: number;
  costs: CostManager;
  enricher?: LiveTier2Enricher;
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
    const { promise, resolve } =
      Promise.withResolvers<Tier2Classification | null>();
    const degraded = () => {
      if (!signal.aborted) {
        incrementCounter("pipeline.live_enrichment_unavailable_total");
        this.warn(sessionId);
      }
      resolve(null);
    };
    const accepted = this.scheduler.enqueue(
      sessionId,
      async () => {
        try {
          resolve(
            signal.aborted
              ? null
              : await this.classify(input, sessionId, signal)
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
    signal: AbortSignal
  ) {
    const { enricher, classifier, costs } = this.options;
    if (enricher) {
      const outcome = await enricher.enrich(input, signal);
      for (const usage of outcome.usage) {
        recordUsage(costs, sessionId, usage);
      }
      if (!signal.aborted && (outcome.labelsOnly || !outcome.classification)) {
        this.warn(sessionId);
      }
      return outcome.classification;
    }
    const outcome = await classifier.classify(input, sessionId);
    incrementCounter("pipeline.live_classifier_requests_total");
    if (outcome.isFallback) {
      incrementCounter("pipeline.live_classifier_degraded_total");
    }
    recordUsage(costs, sessionId, {
      source: "live_classifier",
      model: LIVE_CLASSIFIER_MODEL,
      promptTokens: outcome.promptTokens ?? 0,
      completionTokens: outcome.completionTokens ?? 0,
    });
    return outcome.classification;
  }
}
