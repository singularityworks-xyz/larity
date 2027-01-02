import type { CostManager } from "../../cost/manager";
import { EMBER_ENABLED, LIVE_DECISION_MODEL } from "../../env";
import { createMeetingModeLogger } from "../../logger";
import { incrementCounter } from "../metrics";
import type { LiveAnalysis } from "./live-analyzer";
import type { LiveTier2Usage } from "./tier2-enrichment";

const log = createMeetingModeLogger("live-usage");

interface Usage {
  completionTokens: number;
  model: string;
  promptTokens: number;
  source: "live_decision" | "live_classifier" | LiveTier2Usage["source"];
}

export function recordUsage(
  costs: CostManager,
  sessionId: string,
  { source, model, promptTokens, completionTokens }: Usage
) {
  if (!(promptTokens || completionTokens)) {
    return;
  }
  incrementCounter(`pipeline.${source}_input_tokens_total`, promptTokens);
  incrementCounter(`pipeline.${source}_output_tokens_total`, completionTokens);
  costs
    .recordCost(sessionId, promptTokens, completionTokens, model)
    .catch((error) =>
      log.warn({ err: error, source }, "Live cost recording failed")
    );
}

export function recordDecisionCost(
  costs: CostManager,
  sessionId: string,
  analysis: LiveAnalysis
) {
  incrementCounter("pipeline.live_decision_requests_total");
  if (analysis.incomplete) {
    incrementCounter("pipeline.live_decision_incomplete_total");
  }
  if (!EMBER_ENABLED && (analysis.promptTokens || analysis.completionTokens)) {
    incrementCounter(
      "pipeline.tier4_gemini_input_tokens_total",
      analysis.promptTokens
    );
    incrementCounter(
      "pipeline.tier4_gemini_output_tokens_total",
      analysis.completionTokens
    );
  }
  recordUsage(costs, sessionId, {
    source: "live_decision",
    model: LIVE_DECISION_MODEL,
    promptTokens: analysis.promptTokens,
    completionTokens: analysis.completionTokens,
  });
}
