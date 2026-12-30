import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  classifierOutputLimit,
  decisionOutputLimit,
} from "../../../packages/meeting-mode/src/analysis/output-limits";

// List rates, December 2026. No cached-input credit or negotiated discounts.
// https://deepgram.com/pricing
// https://dev.meta.ai/docs/pricing-rate-limits
const novaPerMinute = { en: 0.0048, multi: 0.0058 };
const diarizationPerMinute = 0.002;
const usd = (n) => Number(n.toFixed(8));

export function emberUsd(input, output) {
  return (0.07 * input + 0.35 * output) / 1_000_000;
}
function count(n, minimum = 0) {
  assert(Number.isSafeInteger(n) && n >= minimum, "Invalid usage or limit");
  return n;
}
function transcription(seconds, language) {
  assert(Number.isFinite(seconds) && seconds > 0);
  assert(Object.hasOwn(novaPerMinute, language));
  return (seconds / 60) * 2 * (novaPerMinute[language] + diarizationPerMinute);
}

export function costEstimate({ seconds, language, counters }) {
  const counter = (k) => count(counters[`pipeline.live_${k}_total`] ?? 0);
  const transport = (k) => count(counters[`pipeline.decision_${k}_total`] ?? 0);
  const embedding = (k) =>
    Object.hasOwn(counters, "pipeline.embedding_requests_total")
      ? count(counters[`pipeline.embedding_${k}_total`] ?? 0)
      : null;
  const measured = Object.hasOwn(counters, "pipeline.decision_requests_total");
  const model = (name) =>
    emberUsd(counter(`${name}_input_tokens`), counter(`${name}_output_tokens`));
  const decision = model("decision");
  const classifier = model("classifier");
  const stt = transcription(seconds, language);
  const subtotal = stt + decision + classifier;
  return {
    seconds,
    language,
    channels: 2,
    decisionEvaluations: counter("decision_requests"),
    decisionRequests: measured
      ? transport("requests")
      : counter("decision_requests"),
    decisionRetries: measured ? transport("retries") : null,
    decisionCooldowns: measured ? transport("cooldown") : null,
    embeddingRequests: embedding("requests"),
    embeddingFailures: embedding("errors"),
    embeddingRateLimits: embedding("rate_limits"),
    embeddingCooldowns: embedding("cooldown"),
    decisionUnmeteredFailures: measured
      ? transport("unmetered_failures")
      : null,
    classifierRequests: counter("classifier_requests"),
    classifierUnmeteredRequests: Object.hasOwn(
      counters,
      "pipeline.live_classifier_unmetered_total"
    )
      ? counter("classifier_unmetered")
      : null,
    degradedClassifications: counter("classifier_degraded"),
    decisionUsd: usd(decision),
    classifierUsd: usd(classifier),
    transcriptionUsd: usd(stt),
    estimatedSubtotalUsd: usd(subtotal),
    meetingHourUsd: usd((subtotal * 3600) / seconds),
    embeddingsUsd: null,
    infrastructureUsd: null,
    billingUsd: null,
    unmeteredRequestsUsd: null,
  };
}

// https://developers.deepgram.com/reference/api-rate-limits
// Published limits are planning defaults, never evidence about an account.
const standard = {
  streams: 150,
  diarizedStreams: 50,
  requestsPerMinute: 3000,
  tokensPerMinute: 4_000_000,
  // Require project evidence. An unpublished allowance gives no capacity.
  embeddingRequestsPerMinute: 0,
  remainingEmbeddingRequests: 0,
};
export function providerPreflight({
  paired = true,
  meetingCount = 100,
  turnsPerMinute = 60,
  embeddingCallsPerMinute = turnsPerMinute,
  language = "multi",
  limits = standard,
  verified = false,
  minutes = 60,
  extraDecisionsPerMinute = 0,
  decisionInput = 1600,
  decisionOutput = 125,
  classifierInput = 2700,
  classifierOutput = 400,
} = {}) {
  count(meetingCount, 1);
  count(turnsPerMinute, 1);
  count(embeddingCallsPerMinute, 1);
  count(minutes, 1);
  count(extraDecisionsPerMinute);
  count(decisionInput, 1);
  count(classifierInput, 1);
  count(decisionOutput, 1);
  count(classifierOutput, 1);
  assert.equal(typeof paired, "boolean");
  const decisionCap = decisionOutputLimit(paired);
  assert(
    decisionOutput <= decisionCap && classifierOutput <= classifierOutputLimit
  );
  const turns = meetingCount * turnsPerMinute;
  const decisions = turns + meetingCount * extraDecisionsPerMinute;
  const required = {
    streams: 2 * meetingCount,
    diarizedStreams: 2 * meetingCount,
    requestsPerMinute: count(turns + decisions),
    embeddingRequestsPerMinute: count(embeddingCallsPerMinute * meetingCount),
    remainingEmbeddingRequests: count(
      embeddingCallsPerMinute * meetingCount * minutes
    ),
    // Include the provider's output reservation while requests are pending.
    tokensPerMinute: count(
      (decisionInput + decisionCap) * decisions +
        (classifierInput + classifierOutputLimit) * turns
    ),
  };
  const shortfalls = Object.keys(required).filter(
    (k) => count(limits[k]) < required[k]
  );
  const decisionUsd =
    minutes * decisions * emberUsd(decisionInput, decisionOutput);
  const classifierUsd =
    minutes * turns * emberUsd(classifierInput, classifierOutput);
  const transcriptionUsd = meetingCount * transcription(minutes * 60, language);
  return {
    sufficient: verified === true && limits !== standard && !shortfalls.length,
    accountVerified: verified === true && limits !== standard,
    shortfalls,
    required,
    limits,
    meetingCount,
    minutes,
    turnsPerMinute,
    embeddingCallsPerMinute,
    extraDecisionsPerMinute,
    language,
    paired,
    reservedOutputPerRequest: {
      decision: decisionCap,
      classifier: classifierOutputLimit,
    },
    assumedTokens: {
      decisionInput,
      decisionOutput,
      classifierInput,
      classifierOutput,
    },
    decisionUsd: usd(decisionUsd),
    classifierUsd: usd(classifierUsd),
    transcriptionUsd: usd(transcriptionUsd),
    estimatedUsd: usd(decisionUsd + classifierUsd + transcriptionUsd),
    excluded: [
      "ramp",
      "other account traffic",
      "unmetered requests",
      "infrastructure",
      "embeddings",
    ],
  };
}
if (import.meta.main) {
  const options = process.argv[2]
    ? JSON.parse(readFileSync(process.argv[2], "utf8"))
    : {};
  const result = providerPreflight(options);
  console.log(JSON.stringify(result, null, 2));
  if (!result.sufficient) {
    process.exitCode = 1;
  }
}
