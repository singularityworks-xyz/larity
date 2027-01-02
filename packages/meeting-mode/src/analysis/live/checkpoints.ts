import { parseAlertIssue, personalCategory } from "@larity/contracts/alerts";
import {
  type Lease,
  readTurnAnalysis,
  saveSpeakerSignal,
  saveTurnAnalysis,
} from "@larity/db/meeting-runtime";
import { z } from "zod";
import type { Alert } from "../../alerts/types";
import {
  currentMappings,
  withoutRevokedIdentity,
} from "../../transcript/speakers/mappings";
import {
  createDisputedSpeaker,
  type Utterance,
} from "../../transcript/utterances/types";
import { tier4AlertTypeLiterals, tier4ResponseSchema } from "../types";

const space = /\s+/u;
const address = z.number().int().nonnegative();
const receipt = z.object({
  support: z
    .object({ utteranceId: z.string().min(1), claimIndex: address })
    .optional(),
  issue: z
    .object({ id: z.string(), at: z.number(), claim: z.number() })
    .refine((v) => !!parseAlertIssue(v))
    .optional(),
  id: z.string().min(1),
  category: z.enum(tier4AlertTypeLiterals.filter((kind) => kind !== "none")),
  claimIndex: address,
  targetUserId: z.string().min(1).optional(),
});
const correction = z.object({
  utteranceId: z.string().min(1),
  claimIndex: address,
});
const speakerSignal = z.object({
  key: z.string().min(1),
  category: z.enum([
    "tone_warning",
    "client_disengagement",
    "missing_clarity",
    "undiscussed_agenda",
  ]),
  targetUserId: z.string().min(1).optional(),
  delivered: z.boolean(),
});
export type SpeakerSignal = z.infer<typeof speakerSignal>;
const reviewResponse = tier4ResponseSchema.safeExtend({
  claimIndex: address.optional(),
  clarityTopicId: z.string().optional(),
  evidenceId: z.string().optional(),
  evidenceClause: address.optional(),
  assuranceClause: address.optional(),
  assuranceOffset: address.optional(),
  assuranceEvidenceId: z.string().min(1).optional(),
  guardrail: z
    .object({
      clientId: z.string().nullable(),
      id: z.string(),
      name: z.string(),
      ruleType: z.string(),
      scope: z.enum(["organization", "client"]),
      severity: z.enum(["BLOCK", "WARNING", "INFO"]),
    })
    .optional(),
  issue: receipt.shape.issue,
  recheckTrigger: z.boolean().optional(),
});
export const reviewProgressSchema = z.object({
  context: z.hash("sha256"),
  page: z.number().int().positive(),
  responses: z.array(reviewResponse).max(144),
  corrections: z.array(correction).max(4),
  recheckSilence: z.boolean().optional(),
});
export type ReviewProgress = z.infer<typeof reviewProgressSchema>;
export const checkpointSchema = z.object({
  version: z.literal(1),
  state: z.enum([
    "pending",
    "deferred",
    "complete",
    "filtered",
    "recovered",
    "unresolved",
  ]),
  attempt: address,
  retryClaims: z
    .array(
      receipt.pick({ claimIndex: true, category: true, targetUserId: true })
    )
    .min(1)
    .optional(),
  reviewProgress: reviewProgressSchema.optional().catch(undefined),
  signals: z.record(z.string().min(1), speakerSignal).optional(),
  reason: z.string().optional(),
  outcome: z
    .object({
      delivered: z.array(receipt).optional(),
      undelivered: z.array(receipt).optional(),
      corrections: z.array(correction).optional(),
      findings: z
        .array(receipt.extend({ description: z.string().min(1).max(600) }))
        .optional(),
      withdrawalPending: z.boolean().optional(),
      withdrawalRoutes: z
        .array(receipt.extend({ utteranceId: z.string().min(1) }))
        .optional(),
    })
    .optional(),
});
export type Checkpoint = z.infer<typeof checkpointSchema>;
export type RetryClaims = NonNullable<Checkpoint["retryClaims"]>;
export type Receipt = z.infer<typeof receipt>;
export type Outcome = NonNullable<Checkpoint["outcome"]>;
export type Finding = NonNullable<Outcome["findings"]>[number];
export interface StoredAnalysis {
  checkpoint: Checkpoint;
  sourceTextChanged?: boolean;
  utterance: Utterance;
}
export type SignalSource = Pick<Utterance, "sessionId" | "utteranceId">;
export interface AnalysisStore {
  load: (pendingOnly?: boolean) => Promise<StoredAnalysis[]>;
  reload?: (turnId: string) => Promise<StoredAnalysis | undefined>;
  save: (turn: Utterance, checkpoint: Checkpoint) => Promise<boolean>;
  saveSignal?: (
    turn: SignalSource,
    id: string,
    signal: SpeakerSignal
  ) => Promise<boolean>;
}

export function deliveryReceipt(alert: Alert): Receipt | undefined {
  if (alert.claimIndex === undefined || alert.routing === "both") {
    return;
  }
  if (personalCategory(alert.category) !== (alert.routing === "personal")) {
    return;
  }
  if (
    alert.routing === "personal" &&
    (!alert.targetUserId ||
      alert.speaker.userId !== alert.targetUserId ||
      alert.speaker.type !== "TEAM" ||
      !(alert.speaker.confidence > 0))
  ) {
    return;
  }
  return {
    id: alert.id,
    ...(alert.issue ? { issue: alert.issue } : {}),
    category: alert.category,
    claimIndex: alert.claimIndex,
    targetUserId: alert.targetUserId,
  };
}

// A provider retry can change its category. A missed private notification
// must never become a shared finding or be delivered to a new recipient.
export function sameDeliveryAudience(
  outcome: Outcome | undefined,
  next: Receipt
) {
  const prior = outcome?.undelivered?.filter(
    (r) => r.claimIndex === next.claimIndex
  );
  return (
    !prior?.length ||
    prior.some(
      (r) =>
        r.targetUserId === next.targetUserId &&
        personalCategory(r.category) === personalCategory(next.category)
    )
  );
}

export function missingDelivery(outcome: Outcome | undefined) {
  return (
    outcome?.undelivered?.some(
      (failed) =>
        !outcome.findings?.some(
          (item) =>
            item.id === failed.id &&
            item.claimIndex === failed.claimIndex &&
            item.category === failed.category &&
            item.targetUserId === failed.targetUserId
        )
    ) ?? false
  );
}

export function reviewFinding(alert: Alert, receipt: Receipt): Finding {
  const description = [
    alert.guardrail?.name ?? alert.title,
    alert.surfaceReason,
  ]
    .filter(Boolean)
    .join(" — ")
    .slice(0, 600);
  return { ...receipt, description };
}

const identity = z.object({
  speakerId: z.string(),
  userId: z.string().optional(),
  type: z.enum(["TEAM", "EXTERNAL"]),
  confidence: z.number().min(0).max(1),
  name: z.string(),
  nameDisputed: z.boolean().optional(),
  isCurrentUser: z.boolean(),
  isHost: z.boolean().optional(),
  diarizationIndices: z.array(z.number()),
  speechTimestamp: z.number(),
});

// Capture this owner's lease once. An abandoned callback must never inherit
// the generation of a later connection for the same session.
export function analysisStore(lease: Lease, sessionId: string): AnalysisStore {
  return {
    saveSignal: (turn, id, signal) => {
      if (turn.sessionId !== sessionId) {
        return Promise.resolve(false);
      }
      return saveSpeakerSignal(lease, sessionId, turn.utteranceId, id, signal);
    },
    save: (turn, checkpoint) => {
      const { state, attempt, reason, outcome } = checkpoint;
      if (turn.sessionId !== sessionId || state === "pending") {
        return Promise.resolve(false);
      }
      return saveTurnAnalysis(
        lease,
        sessionId,
        turn.utteranceId,
        {
          state,
          retryClaims: checkpoint.retryClaims,
          reviewProgress: checkpoint.reviewProgress,
          attempt,
          reason,
          outcome,
        },
        turn.revision
      );
    },
    reload: async (turnId) => {
      const [row] = await readTurnAnalysis(
        lease,
        sessionId,
        undefined,
        true,
        turnId
      );
      if (row) {
        return storedAnalysis(row, sessionId, await currentMappings(sessionId));
      }
    },
    load: async (pendingOnly) => {
      const restored: StoredAnalysis[] = [];
      let cursor: string | undefined;
      let mappings: Awaited<ReturnType<typeof currentMappings>> | undefined;
      for (;;) {
        const rows = await readTurnAnalysis(
          lease,
          sessionId,
          cursor,
          pendingOnly
        );
        for (const row of rows) {
          mappings ??= await currentMappings(sessionId);
          restored.push(storedAnalysis(row, sessionId, mappings));
        }
        cursor = rows.at(-1)?.turnId;
        if (!cursor || rows.length < 128 || pendingOnly) {
          break;
        }
      }
      return restored.sort(
        (a, b) => a.utterance.timestamp - b.utterance.timestamp
      );
    },
  };
}

type CanonicalRow = Awaited<ReturnType<typeof readTurnAnalysis>>[number];
export function storedAnalysis(
  row: CanonicalRow,
  sessionId: string,
  mappings: Awaited<ReturnType<typeof currentMappings>>
): StoredAnalysis {
  const { speechTimestamp, ...speaker } = identity.parse(row.speaker);
  const checkpoint = checkpointSchema.parse(row.analysis);
  const safeSpeaker = row.sourceRevoked
    ? createDisputedSpeaker(row.channel === 0 ? 999 : 1999)
    : withoutRevokedIdentity(speaker, (index) => mappings.get(index));
  return {
    checkpoint,
    sourceTextChanged: row.sourceTextChanged,
    utterance: {
      sessionId,
      utteranceId: row.turnId,
      revision: row.sourceRevision ?? 1,
      startOffset: Number(row.offsetSamples) / 16_000,
      duration: row.lengthSamples / 16_000,
      channel: row.channel,
      text: row.text,
      timestamp:
        typeof row.sourceTimestamp === "number"
          ? row.sourceTimestamp
          : speechTimestamp,
      speaker: safeSpeaker,
      mergedCount: 1,
      confidenceScore: safeSpeaker.confidence,
      wordCount: row.text.trim().split(space).length,
    },
  };
}
