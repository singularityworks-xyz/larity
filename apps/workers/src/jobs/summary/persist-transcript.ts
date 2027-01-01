import { prisma } from "@larity/db/client";
import { generateEmbedding } from "./embeddings";

interface TranscriptUtterance {
  channel: number;
  duration: number;
  speaker: string;
  text: string;
  timestamp: number;
}

const words = /\s+/;
const batchSize = 12;

export function embeddingCache(
  onUnavailable: () => void,
  embed = generateEmbedding
) {
  const pending = new Map<string, Promise<number[] | null>>();
  let unavailable = false;
  return (text: string) => {
    const hit = pending.get(text);
    if (hit) {
      return hit;
    }
    if (unavailable) {
      return Promise.resolve(null);
    }
    const request = embed(text).catch(() => {
      if (!unavailable) {
        unavailable = true;
        onUnavailable();
      }
      return null;
    });
    pending.set(text, request);
    return request;
  };
}

export async function mapBatches<T, U>(
  items: T[],
  transform: (item: T) => Promise<U>
) {
  const result: U[] = [];
  for (let start = 0; start < items.length; start += batchSize) {
    result.push(
      ...(await Promise.all(
        items.slice(start, start + batchSize).map(transform)
      ))
    );
  }
  return result;
}

export async function persistUtterances(
  clientId: string,
  meetingId: string,
  revision: number,
  utterances: TranscriptUtterance[],
  embed: ReturnType<typeof embeddingCache>
) {
  const eligible = utterances.filter(
    (u) => u.text.trim().split(words).length >= 4
  );
  const rows = await mapBatches(eligible, async (u) => ({
    ...u,
    embedding: await embed(u.text),
  }));
  // Store the transcript even if optional semantic indexing is unavailable.
  await prisma.$transaction(
    async (tx) => {
      const key = { meetingId, revision, stage: "INDEX" as const };
      const claimed = await tx.meetingStage.updateMany({
        where: { ...key, finishedAt: null },
        data: { finishedAt: new Date() },
      });
      if (!claimed.count) {
        return;
      }
      await tx.transcriptUtterance.deleteMany({ where: { meetingId } });
      for (let i = 0; i < rows.length; i += 100) {
        const payload = JSON.stringify(rows.slice(i, i + 100));
        await tx.$executeRaw`INSERT INTO transcript_utterances
     (id,"meetingId","clientId",speaker,text,"timestamp",duration,channel,embedding)
     SELECT gen_random_uuid()::text,${meetingId},${clientId},x.speaker,x.text,x."timestamp",x.duration,x.channel,x.embedding::text::vector
     FROM jsonb_to_recordset(${payload}::jsonb)
       AS x(speaker text,text text,"timestamp" double precision,duration double precision,channel int,embedding jsonb)`;
      }
      await tx.meetingRuntime.updateMany({
        where: { meetingId, revision, state: "PROCESSING" },
        data: { state: "READY" },
      });
      await tx.meetingStage.update({
        where: {
          meetingId_revision_stage: { meetingId, revision, stage: "SUMMARY" },
        },
        data: { finishedAt: new Date() },
      });
    },
    { timeout: 30_000 }
  );
}
