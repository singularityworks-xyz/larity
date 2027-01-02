import type { ClaimRevision, Commitment } from "../../commitment/types";
import {
  buildPreloadedConstraintInputs,
  extractStructuralConstraintsFromUtterance,
} from "../../constraint/manager";
import type {
  Constraint,
  PreloadedContextPayload,
} from "../../constraint/types";
import type { Utterance } from "../../transcript/utterances/types";
import { Tier1StructuralDetector } from "../tiers/tier1/tier1";
import { buildAlertFromTier4Response } from "../tiers/tier4/tier4-alert";
import { assembleTier4Context } from "../tiers/tier4/tier4-context";
import type { Tier2Classification } from "../types";
import {
  type Checkpoint,
  type Finding,
  missingDelivery,
  reviewFinding,
  type StoredAnalysis,
  sameDeliveryAudience,
} from "./checkpoints";
import { claimSpans } from "./claims";
import { minimumAttemptMs, waitForDecisionDelay } from "./decision-requests";
import {
  activeCommitments,
  activeConstraints,
  preloadedEvidence,
} from "./evidence";
import type { LiveAnalysis, LiveAnalyzer } from "./live-analyzer";
import { reviewDecision, scopedResponses } from "./review-decision";
import { LiveRevisions } from "./revisions";

interface Options {
  analyzer: LiveAnalyzer;
  commitmentUtteranceIds?: ReadonlySet<string>;
  deadline?: number;
  payload: PreloadedContextPayload | null;
  rows: StoredAnalysis[];
  save: (turn: Utterance, checkpoint: Checkpoint) => Promise<boolean>;
  scope: Pick<
    PreloadedContextPayload,
    "sessionId" | "meetingId" | "orgId" | "clientId"
  >;
  signal: AbortSignal;
}

const unknown: Tier2Classification = {
  intent: "general",
  commitmentType: null,
  tone: "neutral",
  riskSignals: [],
  extractedData: {},
  confidence: 0,
};

function matches(
  payload: PreloadedContextPayload | null,
  scope: Options["scope"]
): payload is PreloadedContextPayload {
  return (
    payload?.version === 1 &&
    payload.clientId === scope.clientId &&
    payload.orgId === scope.orgId &&
    payload.meetingId === scope.meetingId &&
    payload.sessionId === scope.sessionId
  );
}

function reviewOutcome(
  row: StoredAnalysis,
  analysis: LiveAnalysis,
  revisions: LiveRevisions
) {
  const turn = row.utterance;
  const prior = row.checkpoint.outcome;
  // Sealed review has no live delivery path to confirm a missed replacement.
  if (analysis.corrections?.length && prior?.undelivered?.length) {
    return;
  }
  const delivered = new Set(prior?.delivered?.map((r) => r.id));
  const findings = new Map<string, Finding>(
    prior?.findings?.map((f) => [f.id, f])
  );
  for (const response of analysis.responses ?? []) {
    const alert = buildAlertFromTier4Response({
      prior,
      response,
      speaker: turn.speaker,
      triggerUtteranceId: turn.utteranceId,
      topicId: turn.topicId,
    });
    if (analysis.corrections?.length && !alert) {
      return;
    }
    if (!alert) {
      continue;
    }
    const receipt = revisions.replacementReceipt(
      turn,
      analysis.corrections ?? [],
      response,
      alert
    );
    if (!receipt) {
      if (revisions.hasAudienceConflict(turn.utteranceId)) {
        continue;
      }
      return;
    }
    if (!delivered.has(alert.id) && sameDeliveryAudience(prior, receipt)) {
      findings.set(receipt.id, reviewFinding(alert, receipt));
    }
  }
  if (revisions.hasAudienceConflict(turn.utteranceId)) {
    return { ...prior, findings: Array.from(findings.values()) };
  }
  const corrections =
    analysis.corrections?.map(({ claimIndex, utteranceId }) => ({
      claimIndex,
      utteranceId,
    })) ?? prior?.corrections;
  return { ...prior, corrections, findings: Array.from(findings.values()) };
}

function nextCheckpoint(
  row: StoredAnalysis,
  analysis: LiveAnalysis,
  revisions: LiveRevisions
): Checkpoint {
  const attempt = row.checkpoint.attempt;
  const risks = scopedResponses(
    analysis.responses ?? [],
    row.checkpoint.retryClaims
  );
  const outcome =
    analysis.incomplete ||
    !risks ||
    (row.checkpoint.retryClaims && analysis.corrections?.length)
      ? undefined
      : reviewOutcome(row, { ...analysis, responses: risks }, revisions);
  if (!outcome) {
    return {
      ...row.checkpoint,
      attempt,
      state: "unresolved",
      reason: "sealed_incomplete",
    };
  }
  const conflict = revisions.hasAudienceConflict(row.utterance.utteranceId);
  if (conflict || missingDelivery(outcome)) {
    return {
      version: 1,
      state: "unresolved",
      reason: conflict ? "replacement_audience" : "sealed_delivery",
      attempt,
      outcome,
    };
  }
  return { version: 1, state: "recovered", attempt, outcome };
}

function unfinished({ checkpoint }: StoredAnalysis) {
  return checkpoint.state === "pending" || checkpoint.state === "deferred";
}

// A summary commitment is shared. Never repurpose a flagged, unresolved or
// revised turn as a new commitment, even when a delivery later succeeded.
export function permitsCommitmentRecovery({ checkpoint }: StoredAnalysis) {
  const { state, outcome, signals } = checkpoint;
  return (
    (state === "complete" || state === "recovered") &&
    !(
      outcome?.delivered?.length ||
      outcome?.undelivered?.length ||
      outcome?.findings?.length ||
      outcome?.withdrawalPending ||
      outcome?.withdrawalRoutes?.length ||
      outcome?.corrections?.length ||
      Object.keys(signals ?? {}).length
    )
  );
}

// The live queue may exhaust its retries during a provider interruption.
// A failed review writes sealed_incomplete, which is terminal across restarts.
export function needsReview(row: StoredAnalysis) {
  return (
    unfinished(row) ||
    (row.checkpoint.state === "unresolved" &&
      row.checkpoint.reason === "retry_limit")
  );
}

function invalidRetry(row: StoredAnalysis, claims?: number[]) {
  if (!claims) {
    return false;
  }
  const spans = claimSpans(row.utterance.text);
  return row.sourceTextChanged || claims.some((i) => !spans[i]);
}

// The worker's existing review deadline also bounds this wait. A pause
// extended by another request must be checked again before taking ownership.
async function readyForReview(
  analyzer: LiveAnalyzer,
  sessionId: string,
  signal: AbortSignal,
  deadline: number
) {
  while (!signal.aborted) {
    const ms = analyzer.cooldownMs?.(sessionId) ?? 0;
    if (deadline - performance.now() < ms + minimumAttemptMs) {
      return false;
    }
    if (ms <= 0) {
      return true;
    }
    try {
      await waitForDecisionDelay(Math.min(ms, 60_000), signal);
    } catch (error) {
      if (!signal.aborted) {
        throw error;
      }
    }
  }
  return false;
}

// No publisher exists here. Even a critical result after the live room closes
// goes to the authorized review projection. Reconstruct changes in speech order
// from checkpoints so a restart never needs to mutate the sealed manifest.
export async function settleAnalysis({
  scope,
  rows,
  payload,
  analyzer,
  commitmentUtteranceIds,
  deadline = Number.POSITIVE_INFINITY,
  signal,
  save,
}: Options) {
  const revisions = new LiveRevisions();
  const edits = new Map<string, ClaimRevision>();
  const detector = new Tier1StructuralDetector();
  const context = matches(payload, scope) ? payload : null;
  const constraints: Constraint[] = context
    ? buildPreloadedConstraintInputs(context)
    : [];
  detector.seedContext(scope.sessionId, context);
  const history: Utterance[] = [];
  const commitments: Commitment[] = [];
  const usage = { recovered: 0, promptTokens: 0, completionTokens: 0 };
  async function record(row: StoredAnalysis, next: Checkpoint) {
    if (!(await save(row.utterance, next))) {
      throw new Error("Summary ownership changed");
    }
    row.checkpoint = { ...next, signals: row.checkpoint.signals };
  }

  async function evaluate(row: StoredAnalysis) {
    if (signal.aborted || !needsReview(row)) {
      return;
    }
    const turn = row.utterance;
    if (row.checkpoint.outcome?.withdrawalPending) {
      const next: Checkpoint = {
        ...row.checkpoint,
        attempt: row.checkpoint.attempt + 1,
        state: "unresolved",
        reason: "closed_withdrawal",
      };
      await record(row, next);
      return;
    }
    if (!context) {
      return;
    }
    const recentUtterances = history
      .map((u) => ({
        ...u,
        text: revisions.activeText(u.utteranceId, u.text),
      }))
      .filter((u) => u.text);
    const current = assembleTier4Context({
      grouped: true,
      utterance: turn,
      recentUtterances,
      payload: context,
      tier1: detector.detect(turn),
      tier2: unknown,
      tier3: {
        forceTier4: true,
        ledgerMatches: [],
        memoryMatches: preloadedEvidence(context, turn),
        noveltyScore: 0,
      },
      topicSummary: "",
      allCommitments: activeCommitments(commitments, turn, revisions),
      allConstraints: activeConstraints(
        constraints,
        turn,
        recentUtterances,
        revisions
      ),
    });
    const retry = row.checkpoint.retryClaims;
    if (retry) {
      current.retryClaims = [...new Set(retry.map((r) => r.claimIndex))];
    } else {
      current.correctionCandidates = revisions.claims.candidates(turn);
    }
    current.revisedClaims = revisions.claims.related(turn, recentUtterances);
    const invalid = invalidRetry(row, current.retryClaims);
    const ready =
      invalid ||
      (await readyForReview(analyzer, scope.sessionId, signal, deadline));
    if (signal.aborted || !ready) {
      return;
    }
    // The sealed pass has one paid attempt. An interrupted worker leaves a
    // visible unresolved result, even if the process dies during inference.
    await record(row, {
      ...row.checkpoint,
      attempt: Math.max(1, row.checkpoint.attempt) + 1,
      state: "unresolved",
      reason: "sealed_interrupted",
    });
    if (invalid) {
      await record(row, { ...row.checkpoint, reason: "sealed_incomplete" });
      return;
    }
    const analysis = await reviewDecision(
      analyzer,
      current,
      {
        speaker: turn.speaker,
        utterance: turn.text,
        recentSameSpeaker: [],
      },
      signal,
      undefined,
      row.checkpoint.reviewProgress
    );
    usage.promptTokens += analysis.promptTokens;
    usage.completionTokens += analysis.completionTokens;
    if (!signal.aborted) {
      const next = nextCheckpoint(row, analysis, revisions);
      await record(row, next);
      if (next.state === "recovered") {
        usage.recovered++;
      }
    }
  }
  if (rows.some((r) => r.utterance.sessionId !== scope.sessionId)) {
    throw new Error("Mismatched analysis session");
  }
  for (const row of rows.toSorted(
    (a, b) => a.utterance.timestamp - b.utterance.timestamp
  )) {
    const turn = row.utterance;
    await evaluate(row);
    revisions.restore(row);
    for (const edit of revisions.snapshot(turn.utteranceId).corrections ?? []) {
      const revision = revisions.claims.revision(edit.utteranceId, turn);
      if (revision) {
        edits.set(edit.utteranceId, revision);
      }
    }
    constraints.push(
      ...extractStructuralConstraintsFromUtterance(turn).map((candidate) => ({
        ...candidate,
        id: `spoken:${turn.utteranceId}:${candidate.type}`,
        topicIds: candidate.topicIds ?? [],
      }))
    );
    if (
      commitmentUtteranceIds?.has(turn.utteranceId) &&
      permitsCommitmentRecovery(row) &&
      turn.speaker.confidence > 0 &&
      !turn.speaker.nameDisputed
    ) {
      commitments.push({
        id: turn.utteranceId,
        utteranceId: turn.utteranceId,
        timestamp: turn.timestamp,
        statement: turn.text,
        normalizedStatement: turn.text,
        status: "confirmed",
        type: "general",
        topicId: turn.topicId ?? "general",
        speaker: turn.speaker,
        embedding: [],
        relatedCommitments: [],
      });
    }
    history.push(turn);
    if (history.length > 48) {
      history.shift();
    }
  }
  return {
    ...usage,
    pending: rows.filter(unfinished).length,
    unresolved: rows.filter(
      ({ checkpoint }) =>
        checkpoint.state === "unresolved" ||
        Object.values(checkpoint.signals ?? {}).some((s) => !s.delivered)
    ).length,
    revisions: Array.from(edits.values()),
  };
}
