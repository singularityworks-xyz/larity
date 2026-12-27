import { personalCategory } from "@larity/contracts/alerts";
import { speakerStillAssigned } from "@larity/contracts/speakers";
import { z } from "zod";
import {
  checkpointSchema,
  type Finding,
  missingDelivery,
  type Outcome,
  type SpeakerSignal,
  sameDeliveryAudience,
} from "./checkpoints";

export interface ReviewRow {
  analysis: unknown;
  channel: number;
  offsetSamples: bigint;
  speaker: unknown;
  turnId: string;
}
interface ReviewFinding {
  description: string;
  id: string;
  personal: boolean;
  timestamp: number;
}

const identity = z.object({
  type: z.enum(["TEAM", "EXTERNAL"]),
  userId: z.string().optional(),
  speakerId: z.string().optional(),
  diarizationIndices: z.unknown().optional(),
  confidence: z.number().min(0).max(1),
});

function owner(row: ReviewRow, speakerMappings?: unknown) {
  const parsed = identity.safeParse(row.speaker);
  if (!parsed.success || parsed.data.confidence <= 0) {
    return;
  }
  const { type, userId, speakerId, diarizationIndices } = parsed.data;
  const id = type === "TEAM" ? userId : speakerId;
  if (!id) {
    return;
  }
  // Manual voice changes only affect the remote track. Older microphone
  // turns can lack a voice number altogether.
  if (
    type === "TEAM" &&
    row.channel !== 0 &&
    !speakerStillAssigned(speakerMappings, id, diarizationIndices)
  ) {
    return;
  }
  return JSON.stringify([row.channel, type, id]);
}

function visible(
  row: ReviewRow,
  finding: Finding | SpeakerSignal,
  userId: string,
  speakerMappings: unknown
) {
  if (!personalCategory(finding.category)) {
    return finding.targetUserId === undefined;
  }
  return (
    !!userId &&
    finding.targetUserId === userId &&
    owner(row, speakerMappings) ===
      JSON.stringify([row.channel, "TEAM", userId])
  );
}

// Only the authenticated viewer's projection leaves the service. Do not put
// these findings in shared prompts, search documents or shared summary JSON.
export function reviewFindings(
  rows: ReviewRow[],
  userId: string,
  speakerMappings?: unknown
) {
  const sources = new Map(rows.map((row) => [row.turnId, row]));
  const revisions = new Map<string, Set<number>>();
  const candidates: Array<{ row: ReviewRow; finding: Finding }> = [];
  let incomplete = false;
  for (const row of rows) {
    if (row.analysis === null) {
      continue;
    }
    const result = checkpointSchema.safeParse(row.analysis);
    if (!result.success) {
      incomplete = true;
      continue;
    }
    const { state, outcome, signals } = result.data;
    if (
      state === "pending" ||
      state === "deferred" ||
      state === "unresolved" ||
      Object.values(signals ?? {}).some(
        (item) => !item.delivered && visible(row, item, userId, speakerMappings)
      ) ||
      outcome?.withdrawalPending ||
      missingDelivery(outcome)
    ) {
      incomplete = true;
    }
    collectCorrections(row, outcome?.corrections, sources, revisions);
    if (
      state !== "recovered" &&
      !outcome?.withdrawalPending &&
      state !== "unresolved"
    ) {
      continue;
    }
    for (const finding of outcome?.findings ?? []) {
      if (
        sameDeliveryAudience(outcome, finding) &&
        visible(row, finding, userId, speakerMappings)
      ) {
        candidates.push({ row, finding });
      }
    }
  }
  return {
    incomplete,
    findings: activeFindings(candidates, revisions),
  };
}

function collectCorrections(
  row: ReviewRow,
  edits: Outcome["corrections"],
  sources: Map<string, ReviewRow>,
  revisions: Map<string, Set<number>>
) {
  // A later reassignment revokes access to coaching. It cannot undo an
  // already committed withdrawal between matching historical speakers.
  const author = owner(row);
  if (!author) {
    return;
  }
  for (const edit of edits ?? []) {
    const source = sources.get(edit.utteranceId);
    if (
      !source ||
      source.offsetSamples >= row.offsetSamples ||
      owner(source) !== author
    ) {
      continue;
    }
    const indices = revisions.get(edit.utteranceId) ?? new Set<number>();
    indices.add(edit.claimIndex);
    revisions.set(edit.utteranceId, indices);
  }
}
function activeFindings(
  candidates: Array<{ row: ReviewRow; finding: Finding }>,
  revisions: Map<string, Set<number>>
) {
  const active = new Map<string, ReviewFinding>();
  for (const { row, finding } of candidates) {
    if (
      finding.category !== "information_risk" &&
      revisions.get(row.turnId)?.has(finding.claimIndex)
    ) {
      continue;
    }
    active.set(finding.id, {
      id: finding.id,
      timestamp: Number(row.offsetSamples) / 16_000,
      personal: personalCategory(finding.category),
      description: finding.description,
    });
  }
  return [...active.values()].sort((a, b) => a.timestamp - b.timestamp);
}
