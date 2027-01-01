import { prisma } from "@larity/db/client";
import { currentAlertContract } from "@larity/db/meeting-runtime";
import {
  type ClaimRevision,
  settleSealedMeeting,
  type Utterance,
  unpackEmbeddingFromBase64,
} from "meeting-mode";

export interface RedisCommitment {
  embedding?: number[];
  embeddingBase64?: string;
  extractedData?: unknown;
  id: string;
  normalizedStatement?: string;
  speaker: {
    userId?: string;
    speakerId: string;
    name?: string;
    type: "TEAM" | "EXTERNAL";
  };
  statement: string;
  status: string;
  timestamp: number;
  topicId: string;
  type: string;
  utteranceId: string;
}

export interface SessionLedger {
  commitments: RedisCommitment[];
  revisions: ClaimRevision[];
  sources?: { turn: Utterance; eligible: boolean }[];
}

export function projectLedger(
  commitments: RedisCommitment[],
  revisions: ClaimRevision[]
) {
  const latest = new Map(
    revisions.map((revision) => [revision.utteranceId, revision])
  );
  return {
    revisions: Array.from(latest.values()),
    commitments: commitments.flatMap((item) => {
      const edit = latest.get(item.utteranceId);
      if (!edit) {
        return [item];
      }
      if (!edit.remaining.trim()) {
        return [];
      }
      const {
        embedding: _vector,
        embeddingBase64: _packed,
        normalizedStatement: _text,
        extractedData: _facts,
        ...source
      } = item;
      return [{ ...source, statement: edit.remaining }];
    }),
  };
}

export async function getSessionLedger(
  orgId: string,
  sessionId: string,
  revision: number
): Promise<SessionLedger> {
  const { manifest, meetingId, meeting, alertContract } =
    await prisma.meetingRuntime.findFirstOrThrow({
      where: { sessionId, meeting: { client: { orgId } } },
      select: {
        alertContract: true,
        manifest: true,
        meetingId: true,
        meeting: { select: { clientId: true } },
      },
    });
  const ledger = manifest && typeof manifest === "object" ? manifest : {};
  const commitments =
    "commitments" in ledger && Array.isArray(ledger.commitments)
      ? (ledger.commitments as unknown as RedisCommitment[])
      : [];
  const revisions =
    "revisions" in ledger && Array.isArray(ledger.revisions)
      ? (ledger.revisions as unknown as ClaimRevision[])
      : [];
  const contract = currentAlertContract();
  if (alertContract !== null && alertContract !== contract) {
    throw new Error("Summary worker alert contract mismatch");
  }
  if (contract !== "grouped-v1" && !alertContract?.startsWith("grouped-v2:")) {
    return { commitments, revisions };
  }
  const sources: NonNullable<SessionLedger["sources"]> = [];
  const review = await settleSealedMeeting(
    { orgId, sessionId, meetingId, clientId: meeting.clientId, revision },
    {
      commitmentUtteranceIds: new Set(
        commitments.map((item) => item.utteranceId)
      ),
      onCommitmentSource(turn, eligible) {
        sources.push({ turn, eligible });
      },
    }
  );
  return {
    ...projectLedger(commitments, [...revisions, ...review.revisions]),
    sources,
  };
}

export function getCommitmentEmbedding(commitment: RedisCommitment): number[] {
  if (Array.isArray(commitment.embedding) && commitment.embedding.length > 0) {
    return commitment.embedding;
  }
  if (commitment.embeddingBase64) {
    try {
      return unpackEmbeddingFromBase64(commitment.embeddingBase64);
    } catch (error) {
      console.error("Failed to unpack commitment embedding base64:", error);
    }
  }
  return [];
}
