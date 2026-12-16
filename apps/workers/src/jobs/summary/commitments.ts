import { prisma } from "@larity/db/client";
import { unpackEmbeddingFromBase64 } from "meeting-mode";

export interface RedisCommitment {
  embedding?: number[];
  embeddingBase64?: string;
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

export async function getSessionCommitments(
  orgId: string,
  sessionId: string
): Promise<RedisCommitment[]> {
  const { manifest } = await prisma.meetingRuntime.findFirstOrThrow({
    where: { sessionId, meeting: { client: { orgId } } },
    select: { manifest: true },
  });
  if (
    !manifest ||
    typeof manifest !== "object" ||
    !("commitments" in manifest) ||
    !Array.isArray(manifest.commitments)
  ) {
    return [];
  }
  return manifest.commitments as unknown as RedisCommitment[];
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
