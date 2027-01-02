import { PIPELINE_TRACE_PRETTY_JSON } from "../env";
import { pipelineTraceChannel } from "../events/channels";
import { createMeetingModeLogger } from "../logger";
import type { Utterance } from "../transcript/utterances/types";
import type { PipelineEvaluationResult } from "./engine";
import type { FollowUpTrace } from "./live/follow-up";
import type { Tier1Result, Tier2Classification, Tier3Result } from "./types";

export const PIPELINE_TRACE_VERSION = 1 as const;

export interface PipelineTracePayload {
  dropped: boolean;
  dropReason?: string;
  gate?: {
    runTier4: boolean;
    highSignalEstimate: boolean;
  };
  latencyMs?: {
    tier2?: number;
    retrieval?: number;
    queue?: number;
    delivery?: number;
    analysis?: number;
    decisionRequest?: number;
    validation?: number;
    gate?: number;
    tier4?: number;
    total?: number;
  };
  mode?: "live" | "legacy";
  sessionId: string;
  terminalLine: string;
  tier1?: Pick<Tier1Result, "technicalHit" | "blocklistHit" | "pricingHit">;
  tier2?: Pick<Tier2Classification, "intent" | "confidence"> & {
    classifier?: PipelineEvaluationResult["classifierTrace"];
    riskSignalCount: number;
    stopDeepReason: boolean;
  };
  tier3?: Pick<Tier3Result, "forceTier4" | "noveltyScore"> & {
    memoryMatchCount: number;
    ledgerMatchCount: number;
  };
  tier4?: {
    deliveries?: import("./engine-types").LiveDelivery[];
    decisionTrace?: import("./live/live-analyzer").CandidateTrace[];
    followUpTrace?: FollowUpTrace;
    incomplete?: boolean;
    invoked: boolean;
    surfaced?: boolean;
    ms?: number;
    alertType?: string;
    severity?: string;
    tokens?: { input: number; output: number };
  };
  timestamp: number;
  utteranceId: string;
  v: typeof PIPELINE_TRACE_VERSION;
}

const traceLog = createMeetingModeLogger("pipeline-trace");

function computeHighSignal(
  tier1: Tier1Result | undefined,
  tier2: Tier2Classification | undefined
): boolean {
  if (!(tier1 && tier2)) {
    return false;
  }
  return (
    tier1.blocklistHit ||
    tier1.technicalHit ||
    tier1.pricingHit ||
    tier2.intent === "commitment" ||
    tier2.intent === "decision" ||
    tier2.intent === "concern" ||
    tier2.riskSignals.length > 0
  );
}

function shortUtteranceId(id: string): string {
  return id.length <= 8 ? id : id.slice(0, 8);
}

type Tier4TraceSnap = NonNullable<PipelineTracePayload["tier4"]>;

function assembleTier4Trace(result: PipelineEvaluationResult): Tier4TraceSnap {
  const t4Outcome = result.tier4Outcome;
  const t4Rsp = result.tier4Response;

  return {
    tokens: t4Outcome?.tokens,
    invoked: t4Outcome?.invoked ?? false,
    deliveries: t4Outcome?.deliveries,
    decisionTrace: t4Outcome?.decisionTrace,
    followUpTrace: t4Outcome?.followUpTrace,
    incomplete: t4Outcome?.incomplete,
    surfaced: t4Outcome?.surfaced,
    ms:
      typeof t4Outcome?.latencyMs === "number"
        ? Math.round(t4Outcome.latencyMs)
        : undefined,
    alertType:
      typeof t4Rsp?.alertType === "string" ? t4Rsp.alertType : undefined,
    severity: typeof t4Rsp?.severity === "string" ? t4Rsp.severity : undefined,
  };
}

function formatTier4Brief(
  runTier4: boolean,
  tier4Trace: Tier4TraceSnap
): string {
  if (!runTier4) {
    return "T4(skipped)";
  }
  if (!tier4Trace.invoked) {
    return "T4(no-result)";
  }
  if (tier4Trace.surfaced === true && tier4Trace.alertType) {
    return `T4(surf:${tier4Trace.alertType}:${tier4Trace.ms ?? "?"}ms)`;
  }
  if (tier4Trace.surfaced === false) {
    return `T4(abstain:${tier4Trace.alertType ?? "—"}:${tier4Trace.ms ?? "?"}ms)`;
  }
  return `T4(inv:${tier4Trace.ms ?? "?"}ms)`;
}

function latencySnapshotFromResult(result: PipelineEvaluationResult) {
  return {
    retrieval: result.latencies.retrievalMs,
    queue: result.latencies.queueMs,
    delivery: result.latencies.deliveryMs,
    analysis: result.latencies.analysisMs,
    decisionRequest: result.latencies.decisionRequestMs,
    validation: result.latencies.validationMs,
    tier2: result.latencies.tier2Ms,
    gate: result.latencies.gateMs,
    tier4:
      typeof result.latencies.tier4Ms === "number"
        ? Math.round(result.latencies.tier4Ms)
        : undefined,
    total:
      typeof result.latencies.pipelineBudgetMs === "number"
        ? Math.round(result.latencies.pipelineBudgetMs)
        : undefined,
  };
}

function buildDroppedTracePayload(
  utterance: Utterance,
  result: PipelineEvaluationResult
): PipelineTracePayload {
  return {
    v: PIPELINE_TRACE_VERSION,
    mode: result.mode ?? "legacy",
    sessionId: utterance.sessionId,
    utteranceId: utterance.utteranceId,
    timestamp: utterance.timestamp,
    dropped: true,
    dropReason: result.dropReason ?? "filtered",
    latencyMs: {
      total: result.latencies.pipelineBudgetMs,
    },
    terminalLine: `[pipeline] dropped=${result.dropReason ?? "filtered"} utt=${shortUtteranceId(utterance.utteranceId)}`,
  };
}

export function buildPipelineTracePayload(
  utterance: Utterance,
  result: PipelineEvaluationResult
): PipelineTracePayload {
  if (result.dropped || !result.tier1 || !result.tier2 || !result.tier3) {
    return buildDroppedTracePayload(utterance, result);
  }

  const { tier1, tier2: t2, tier3 } = result;
  const tier2Trace = {
    classifier: result.classifierTrace,
    intent: t2.intent,
    confidence: Math.round(t2.confidence * 100) / 100,
    riskSignalCount: t2.riskSignals.length,
    stopDeepReason: result.tier2StopDeepReasoning ?? false,
  };

  const tier3Trace = {
    forceTier4: tier3.forceTier4,
    noveltyScore: Math.round(tier3.noveltyScore * 1000) / 1000,
    memoryMatchCount: tier3.memoryMatches.length,
    ledgerMatchCount: tier3.ledgerMatches.length,
  };

  const tier4Trace = assembleTier4Trace(result);

  const highSignal = computeHighSignal(tier1, t2);
  const latencyMs = latencySnapshotFromResult(result);

  const t4Brief = formatTier4Brief(result.runTier4, tier4Trace);

  const terminalLine = `[pipeline] utt=${shortUtteranceId(utterance.utteranceId)} | T2 ${tier2Trace.intent} conf=${tier2Trace.confidence} risks=${tier2Trace.riskSignalCount} stopPrep=${tier2Trace.stopDeepReason ? "yes" : "no"} | T3 fT4=${tier3Trace.forceTier4 ? "yes" : "no"} mem=${tier3Trace.memoryMatchCount} led=${tier3Trace.ledgerMatchCount} novel=${tier3Trace.noveltyScore} | gates highSig=${highSignal ? "yes" : "no"} runT4=${result.runTier4 ? "yes" : "no"} | ${t4Brief} | T1 tec=${tier1.technicalHit ? "yes" : "no"} blk=${tier1.blocklistHit ? "yes" : "no"} prc=${tier1.pricingHit ? "yes" : "no"}`;
  return {
    v: PIPELINE_TRACE_VERSION,
    mode: result.mode ?? "legacy",
    sessionId: utterance.sessionId,
    utteranceId: utterance.utteranceId,
    timestamp: utterance.timestamp,
    dropped: false,
    tier1: {
      technicalHit: tier1.technicalHit,
      blocklistHit: tier1.blocklistHit,
      pricingHit: tier1.pricingHit,
    },
    tier2: tier2Trace,
    tier3: tier3Trace,
    gate: {
      runTier4: result.runTier4,
      highSignalEstimate: highSignal,
    },
    tier4: tier4Trace,
    latencyMs,
    terminalLine,
  };
}

type RedisPublish = Pick<
  { publish: (channel: string, msg: string) => Promise<number> },
  "publish"
>;

export function stringifyPipelineTracePayload(
  payload: PipelineTracePayload
): string {
  return PIPELINE_TRACE_PRETTY_JSON
    ? `${JSON.stringify(payload, null, 2)}\n`
    : JSON.stringify(payload);
}

function pipelineTraceCompactLogFields(payload: PipelineTracePayload) {
  return {
    sessionId: payload.sessionId,
    utteranceId: payload.utteranceId,
    dropped: payload.dropped,
    tier2Intent: payload.tier2?.intent,
    runTier4: payload.gate?.runTier4,
    tier4Invoked: payload.tier4?.invoked,
    tier4Surfaced: payload.tier4?.surfaced,
    tier4LatencyMs: payload.tier4?.ms,
    pipelineLatencyMsTotal: payload.latencyMs?.total,
    pipelineMode: payload.mode,
    queueLatencyMs: payload.latencyMs?.queue,
    deliveryLatencyMs: payload.latencyMs?.delivery,
    retrievalLatencyMs: payload.latencyMs?.retrieval,
    analysisLatencyMs: payload.latencyMs?.analysis,
  };
}

function formatPipelineTerminalLog(payload: PipelineTracePayload): string {
  return `${payload.terminalLine}\n${JSON.stringify(payload, null, 2)}`;
}

/**
 * Publish a compact trace after each pipeline pass so realtime (or any subscriber)
 * can print one line beside transcript traffic without running the pipeline.
 */
export async function publishPipelineEvaluationTrace(
  redis: RedisPublish,
  utterance: Utterance,
  result: PipelineEvaluationResult
): Promise<void> {
  const payload = buildPipelineTracePayload(utterance, result);
  const channel = pipelineTraceChannel(utterance.sessionId);

  try {
    await redis.publish(channel, stringifyPipelineTracePayload(payload));
  } catch (error) {
    traceLog.warn(
      { err: error, utteranceId: utterance.utteranceId, channel },
      "Pipeline trace Redis publish failed"
    );
    return;
  }

  if (PIPELINE_TRACE_PRETTY_JSON) {
    traceLog.info(formatPipelineTerminalLog(payload));
    return;
  }

  traceLog.info(pipelineTraceCompactLogFields(payload), payload.terminalLine);
}
