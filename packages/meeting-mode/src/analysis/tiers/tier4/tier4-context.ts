import type { Commitment } from "../../../commitment/types";
import type {
  Constraint,
  PreloadedContextPayload,
} from "../../../constraint/types";
import { sourceFor, speechSource } from "../../../transcript/utterances/source";
import type { Utterance } from "../../../transcript/utterances/types";
import { directCommitments, preloadedEvidence } from "../../live/evidence";
import { selectGuardrails } from "../../live/guardrails";
import type { SpeakerStateSummary } from "../../speaker-state/types";
import type {
  Tier1Result,
  Tier2Classification,
  Tier3Result,
  Tier4CommitmentMatch,
  Tier4Context,
  Tier4HistoricalMatch,
} from "../../types";

function stripEmbedding(commitment: Commitment): Omit<Commitment, "embedding"> {
  const { embedding: _, ...rest } = commitment;
  return rest;
}

const RECENT_UTTERANCE_CHAR_BUDGET = 4800;
const RECENT_UTTERANCE_MAX_ITEMS = 48;

function recentUtteranceLines(utterances: Utterance[]): string[] {
  const lines: string[] = [];
  let chars = 0;
  for (let index = utterances.length - 1; index >= 0; index--) {
    const utterance = utterances[index];
    if (!utterance) {
      continue;
    }
    const line = `${utterance.speaker.name} (${utterance.speaker.type}): ${utterance.text}`;
    if (
      lines.length > 0 &&
      chars + line.length > RECENT_UTTERANCE_CHAR_BUDGET
    ) {
      break;
    }
    lines.unshift(line);
    chars += line.length;
    if (lines.length >= RECENT_UTTERANCE_MAX_ITEMS) {
      break;
    }
  }
  return lines;
}

function historicalWithoutPayloadRow(
  m: Tier3Result["memoryMatches"][number]
): Tier4HistoricalMatch {
  return {
    memoryType: m.type,
    sourceId: m.id,
    item: `[${m.type}:${m.id}] (no preload text; similarity ${m.score.toFixed(3)})`,
    similarity: m.score,
  };
}

function historicalPreloadMissRow(
  m: Tier3Result["memoryMatches"][number]
): Tier4HistoricalMatch {
  return {
    memoryType: m.type,
    sourceId: m.id,
    item: `[${m.type}:${m.id}] preload miss; similarity ${m.score.toFixed(3)}`,
    similarity: m.score,
  };
}

function isoDate(epoch: number): string {
  return new Date(epoch).toISOString();
}

function hydrateDecisionHistorical(
  payload: PreloadedContextPayload,
  m: Tier3Result["memoryMatches"][number]
): Tier4HistoricalMatch | undefined {
  if (m.type !== "decision") {
    return;
  }
  const decision = payload.openDecisions.find((row) => row.id === m.id);
  if (!decision) {
    return;
  }
  return {
    memoryType: m.type,
    sourceId: m.id,
    item: `${decision.title}: ${decision.content}`,
    meetingDate:
      typeof decision.createdAt === "number"
        ? isoDate(decision.createdAt)
        : undefined,
    similarity: m.score,
  };
}

function hydratePolicyHistorical(
  payload: PreloadedContextPayload,
  m: Tier3Result["memoryMatches"][number]
): Tier4HistoricalMatch | undefined {
  if (m.type !== "policy_guardrail") {
    return;
  }
  const pol = payload.activePolicyGuardrails.find((row) => row.id === m.id);
  if (!pol) {
    return;
  }
  return {
    memoryType: m.type,
    sourceId: m.id,
    item: `${pol.name}: ${pol.description}`,
    status: pol.severity,
    similarity: m.score,
  };
}

function hydrateImportantHistorical(
  payload: PreloadedContextPayload,
  m: Tier3Result["memoryMatches"][number]
): Tier4HistoricalMatch | undefined {
  if (m.type !== "important_point") {
    return;
  }
  const prior = payload.priorCommitments.find((row) => row.id === m.id);
  const known =
    prior === undefined
      ? payload.knownConstraints.find((row) => row.id === m.id)
      : undefined;
  const point = prior ?? known;
  if (!point) {
    return;
  }
  return {
    memoryType: m.type,
    sourceId: m.id,
    item: point.content,
    meetingDate:
      typeof point.createdAt === "number"
        ? isoDate(point.createdAt)
        : undefined,
    similarity: m.score,
  };
}

function hydrateOneHistoricalMatch(
  payload: PreloadedContextPayload | null,
  m: Tier3Result["memoryMatches"][number]
): Tier4HistoricalMatch {
  if (m.item) {
    return {
      memoryType: m.type,
      sourceId: m.id,
      item: m.item,
      similarity: m.score,
      meetingDate: m.meetingDate,
      status: m.status,
    };
  }
  if (!payload) {
    return historicalWithoutPayloadRow(m);
  }

  const fromDecision = hydrateDecisionHistorical(payload, m);
  if (fromDecision) {
    return fromDecision;
  }

  const fromPolicy = hydratePolicyHistorical(payload, m);
  if (fromPolicy) {
    return fromPolicy;
  }

  const fromImportant = hydrateImportantHistorical(payload, m);
  if (fromImportant) {
    return fromImportant;
  }

  return historicalPreloadMissRow(m);
}

export function hydrateTier4HistoricalMatches(
  payload: PreloadedContextPayload | null,
  memoryMatches: Tier3Result["memoryMatches"]
): Tier4HistoricalMatch[] {
  if (memoryMatches.length === 0) {
    return [];
  }

  return memoryMatches.map((m) => hydrateOneHistoricalMatch(payload, m));
}

export function hydrateTier4LedgerMatches(
  ledgerMatches: Tier3Result["ledgerMatches"],
  commitments: readonly Commitment[]
): Tier4CommitmentMatch[] {
  const byId = new Map(commitments.map((c) => [c.id, c]));
  const out: Tier4CommitmentMatch[] = [];

  for (const m of ledgerMatches) {
    const c = byId.get(m.id);
    if (c) {
      out.push({ commitment: c, similarity: m.score });
    }
  }

  return out;
}

export function capConstraints(
  constraints: readonly Constraint[],
  limit: number
): Constraint[] {
  const priority = (c: Constraint) => {
    if (c.severity === "BLOCK") {
      return -1;
    }
    if (c.id.startsWith("preloaded-guardrail-")) {
      return 0;
    }
    if (c.type === "legal" || c.type === "policy") {
      return 1;
    }
    return c.source === "meeting" ? 2 : 3;
  };
  const sorted = [...constraints]
    .sort((a, b) => priority(a) - priority(b) || b.confidence - a.confidence)
    .slice(
      0,
      Math.max(constraints.filter((c) => c.severity === "BLOCK").length, limit)
    );

  const capValue = (v: string) => {
    const maxLen = 400;
    if (v.length <= maxLen) {
      return v;
    }
    return `${v.slice(0, maxLen)}…`;
  };

  return sorted.map((constraint) => ({
    ...constraint,
    value:
      constraint.severity === "BLOCK"
        ? constraint.value
        : capValue(constraint.value),
  }));
}

export interface Tier4AssemblyInput {
  allCommitments: readonly Commitment[];
  allConstraints: readonly Constraint[];
  grouped?: boolean;
  maxConstraints?: number;
  payload: PreloadedContextPayload | null;
  recentUtterances: Utterance[];
  speakerStates?: SpeakerStateSummary[];
  tier1: Tier1Result;
  tier2: Tier2Classification;
  tier3: Tier3Result;
  topicSummary: string;
  utterance: Utterance;
}

export function assembleTier4Context(input: Tier4AssemblyInput): Tier4Context {
  const maxConstraints = input.maxConstraints ?? 24;
  const activeRules = input.grouped
    ? selectGuardrails(
        input.payload?.sessionId === input.utterance.sessionId
          ? input.payload
          : null,
        input.utterance.text,
        input.tier3.memoryMatches
          .filter((m) => m.type === "policy_guardrail")
          .map((m) => m.id),
        maxConstraints
      )
    : undefined;
  const memoryMatches =
    input.grouped && input.payload && input.tier3.memoryStatus === "unavailable"
      ? preloadedEvidence(input.payload, input.utterance)
      : input.tier3.memoryMatches;
  const matchedHistoricalItems = hydrateTier4HistoricalMatches(
    input.payload,
    input.grouped
      ? memoryMatches.filter((m) => m.type !== "policy_guardrail")
      : memoryMatches
  );
  const matchedCommitments = hydrateTier4LedgerMatches(
    input.tier3.ledgerMatches,
    input.allCommitments
  );
  if (input.grouped) {
    const { commitments } = directCommitments(
      input.allCommitments,
      input.recentUtterances,
      input.utterance.text,
      matchedCommitments.map(({ commitment }) => commitment)
    );
    matchedCommitments.push(
      ...commitments.map((commitment) => ({
        commitment,
        similarity: null,
      }))
    );
  }
  const base = input.grouped
    ? input.allConstraints.filter(
        (c) => !c.id.startsWith("preloaded-guardrail-")
      )
    : input.allConstraints;
  const relevantConstraints = [
    ...(activeRules?.rules ?? []),
    ...capConstraints(
      base,
      Math.max(0, maxConstraints - (activeRules?.rules.length ?? 0))
    ),
  ];

  return {
    omittedGuardrails: activeRules?.omitted,
    deferredGuardrails: activeRules?.deferred.length
      ? activeRules.deferred
      : undefined,
    [speechSource]: sourceFor(input.utterance),
    triggerTimestamp: input.utterance.timestamp,
    triggerUtteranceId: input.utterance.utteranceId,
    sessionId: input.utterance.sessionId,
    utterance: input.utterance.text,
    speaker: input.utterance.speaker,
    topicId: input.utterance.topicId,
    topicSummary: input.topicSummary || "(no topic label)",
    tier1Result: input.tier1,
    tier2Classification: input.tier2,
    recentUtterances: input.recentUtterances,
    matchedHistoricalItems,
    memoryStatus: input.tier3.memoryStatus,
    matchedCommitments,
    relevantConstraints,
    speakerStates: input.speakerStates,
  };
}

export function tierContextForPromptPayload(
  ctx: Tier4Context
): Record<string, unknown> {
  return {
    utteranceUnderReview: ctx.utterance,
    utteranceId: ctx.triggerUtteranceId,
    topicId: ctx.topicId,
    topicSummary: ctx.topicSummary,
    speaker: ctx.speaker,
    tier2: ctx.tier2Classification,
    tier1: {
      blocklistHit: ctx.tier1Result.blocklistHit,
      technicalHit: ctx.tier1Result.technicalHit,
      pricingHit: ctx.tier1Result.pricingHit,
      detectionSummary: ctx.tier1Result.detections.slice(0, 12),
    },
    matchedHistoricalItems: ctx.matchedHistoricalItems,
    memoryRetrievalStatus: ctx.memoryStatus,
    matchedCommitments: ctx.matchedCommitments.map(
      ({ commitment: c, similarity }) => ({
        similarity,
        commitment: stripEmbedding(c),
      })
    ),
    recentUtterances: recentUtteranceLines(ctx.recentUtterances),
    relevantConstraints: ctx.relevantConstraints.map((constraint) => ({
      id: constraint.id,
      type: constraint.type,
      value: constraint.value,
      source: constraint.source,
      confidence: constraint.confidence,
    })),
    ...(ctx.speakerStates ? { speakerStates: ctx.speakerStates } : {}),
  };
}
