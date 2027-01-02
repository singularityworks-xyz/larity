import { conversation, transcriptOverview } from "@larity/contracts/transcript";
import type { Prisma } from "../prisma/generated/prisma/client";

export async function prepareTranscriptReview(
  tx: Prisma.TransactionClient,
  transcriptId: string
) {
  await tx.$queryRaw`SELECT id FROM transcripts WHERE id = ${transcriptId} FOR UPDATE`;
  const existing = await tx.transcriptReview.findUnique({
    where: { transcriptId },
    select: { revision: true },
  });
  if (existing) {
    return;
  }
  const source = await tx.transcript.findUniqueOrThrow({
    where: { id: transcriptId },
    select: { content: true, duration: true },
  });
  const data = conversation(source);
  await tx.transcriptReview.create({
    data: {
      transcriptId,
      revision: crypto.randomUUID(),
      overview: { ...transcriptOverview(data) },
      turnCount: data.turns.length,
    },
  });
  for (let start = 0; start < data.turns.length; start += 1000) {
    const payload = data.turns.slice(start, start + 1000).map((turn) => ({
      position: turn.index,
      timestamp: turn.timestamp,
      endTime: turn.timestamp + (turn.duration || 0),
      speaker: turn.speaker,
      searchText: `${turn.speaker} ${turn.text}`.toLocaleLowerCase(),
      byteSize: Buffer.byteLength(JSON.stringify(turn)),
      turn,
    }));
    await tx.$executeRaw`
      INSERT INTO transcript_review_turns
        ("transcriptId", position, timestamp, "endTime", speaker, "searchText", turn, "byteSize")
      SELECT ${transcriptId}, x.position, x.timestamp, x."endTime", x.speaker, x."searchText", x.turn, x."byteSize"
      FROM jsonb_to_recordset(${JSON.stringify(payload)}::jsonb) AS x(
        position int, timestamp double precision, "endTime" double precision,
        speaker text, "searchText" text, turn jsonb, "byteSize" int)
    `;
  }
}
