import assert from "node:assert/strict";
import { LiveDecisionAnalyzer } from "../../../packages/meeting-mode/src/analysis/live/live-decision";
import { buildAlertFromTier4Response } from "../../../packages/meeting-mode/src/analysis/tiers/tier4/tier4-alert";
import { comparisonCases } from "./comparison-cases.js";
import { contextFor } from "./decisions.js";
import { emberUsd } from "./usage.js";

export async function evaluateComparison(analyzer, item) {
  const context = contextFor(item);
  context.relevantConstraints = [];
  context.topicSummary = "";
  const start = performance.now();
  const result = await analyzer.analyze(
    context,
    { speaker: context.speaker, utterance: item.text, recentSameSpeaker: [] },
    new AbortController().signal
  );
  const observed = [];
  for (const response of result.responses ?? []) {
    const alert = buildAlertFromTier4Response({
      response,
      speaker: context.speaker,
      triggerUtteranceId: "current",
    });
    if (alert) {
      observed.push({
        category: alert.category,
        claim: response.claimIndex,
        ref: response.evidenceId,
        recipient: alert.routing === "shared" ? "team" : alert.targetUserId,
        severity: alert.severity,
      });
    }
  }
  const elapsedMs = Math.round(performance.now() - start);
  const failed =
    !!result.incomplete || !result.responses || result.promptTokens <= 0;
  const [first] = observed;
  const matched =
    item.expected === null
      ? !observed.length
      : observed.length === 1 &&
        first.category === item.expected &&
        first.ref === "utterance:baseline" &&
        first.claim === 0 &&
        first.recipient === (item.role ? "team" : "ada") &&
        first.severity === "high";
  return {
    id: item.id,
    expected: item.expected,
    observed,
    elapsedMs,
    failed,
    pass: !failed && matched,
    inputTokens: result.promptTokens,
    outputTokens: result.completionTokens,
    estimatedUsd: result.promptTokens
      ? emberUsd(result.promptTokens, result.completionTokens)
      : null,
  };
}

if (import.meta.main) {
  assert.deepEqual(
    process.argv.slice(2),
    ["--live"],
    "Billable synthetic text trial requires --live"
  );
  assert(
    process.env.META_API_KEY && process.env.LIVE_AI_PROVIDER === "meta",
    "Supply Meta verification credentials"
  );
  const modes = [false, true].map((paired) => ({
    paired,
    analyzer: new LiveDecisionAnalyzer({
      provider: "meta",
      grouped: true,
      paired,
    }),
  }));
  let failures = 0;
  for (let round = 1; round <= 5; round++) {
    for (const [index, item] of comparisonCases.entries()) {
      const order = (round + index) % 2 ? modes : modes.toReversed();
      for (const { paired, analyzer } of order) {
        const row = await evaluateComparison(analyzer, item);
        console.log(JSON.stringify({ round, paired, ...row }));
        if (!row.pass) {
          failures++;
        }
      }
    }
  }
  if (failures) {
    process.exitCode = 1;
  }
}
