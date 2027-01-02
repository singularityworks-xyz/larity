import {
  type ReviewTurn,
  type TranscriptOverview,
  type TranscriptReviewPage,
  transcriptPageLimit,
} from "@larity/contracts/transcript";
import type { Prisma } from "@larity/db/prisma";
import { prepareTranscriptReview } from "@larity/db/transcript-review";
import { z } from "zod";
import { prisma } from "../../../lib/prisma";

export const transcriptReviewQuery = z.object({
  after: z.coerce.number().int().min(-1).max(2_147_483_647).default(-1),
  limit: z.coerce.number().int().min(1).max(transcriptPageLimit).default(50),
  q: z.string().trim().max(512).default(""),
  skip: z.coerce.number().int().min(0).max(2_147_483_647).optional(),
  revision: z.uuid().optional(),
  speaker: z.string().max(512).optional(),
  time: z.coerce.number().nonnegative().optional(),
});
type Query = z.infer<typeof transcriptReviewQuery>;
const pageBudget = 192 * 1024;
const likeSpecial = /[\\%_]/g;

async function prepare(meetingId: string, orgId: string) {
  return await prisma.$transaction(
    async (tx) => {
      const [source] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT t.id FROM transcripts t
      JOIN meetings m ON t."meetingId" = m.id
      JOIN clients c ON m."clientId" = c.id
      WHERE m.id = ${meetingId} AND c."orgId" = ${orgId}
      FOR UPDATE OF t
    `;
      if (!source) {
        return false;
      }
      await prepareTranscriptReview(tx, source.id);
      return true;
    },
    { timeout: 30_000 }
  );
}

async function seek(
  tx: Prisma.TransactionClient,
  transcriptId: string,
  time: number
) {
  const covering = await tx.transcriptReviewTurn.findFirst({
    where: { transcriptId, timestamp: { lte: time }, endTime: { gt: time } },
    orderBy: [{ timestamp: "desc" }, { position: "desc" }],
    select: { position: true },
  });
  if (covering) {
    return covering.position;
  }
  const [before, after] = await Promise.all([
    tx.transcriptReviewTurn.findFirst({
      where: { transcriptId, timestamp: { lte: time } },
      orderBy: { position: "desc" },
      select: { position: true, endTime: true },
    }),
    tx.transcriptReviewTurn.findFirst({
      where: { transcriptId, timestamp: { gt: time } },
      orderBy: { position: "asc" },
      select: { position: true, timestamp: true },
    }),
  ]);
  if (!(before && after)) {
    return before?.position ?? after?.position ?? null;
  }
  return time - before.endTime <= after.timestamp - time
    ? before.position
    : after.position;
}

function boundedTurns(
  rows: { position: number; turn: Prisma.JsonValue }[],
  limit: number,
  focus: number | null
) {
  let bytes = 0;
  const turns: ReviewTurn[] = [];
  for (const row of rows.slice(0, limit)) {
    bytes += Buffer.byteLength(JSON.stringify(row.turn));
    if (bytes > pageBudget && turns.length) {
      if (focus !== null && row.position <= focus) {
        turns.length = 0;
        bytes = Buffer.byteLength(JSON.stringify(row.turn));
      } else {
        break;
      }
    }
    turns.push(row.turn as unknown as ReviewTurn);
  }
  return turns;
}

async function read(meetingId: string, orgId: string, query: Query) {
  return await prisma.$transaction(
    async (tx): Promise<TranscriptReviewPage | "changed" | null> => {
      const review = await tx.transcriptReview.findFirst({
        where: { transcript: { meetingId, meeting: { client: { orgId } } } },
        select: {
          transcriptId: true,
          revision: true,
          turnCount: true,
          overview: !query.revision,
        },
      });
      if (!review) {
        return null;
      }
      if (query.revision && query.revision !== review.revision) {
        return "changed";
      }
      const { transcriptId, revision } = review;
      const overview = review.overview as unknown as
        | TranscriptOverview
        | undefined;
      const focus =
        query.time === undefined
          ? null
          : await seek(tx, transcriptId, query.time);
      const offset =
        focus === null
          ? query.after
          : Math.max(-1, focus - Math.floor(query.limit / 2) - 1);
      const where = {
        transcriptId,
        speaker: query.speaker || undefined,
        searchText: query.q
          ? {
              contains: query.q
                .toLocaleLowerCase()
                .replace(likeSpecial, "\\$&"),
            }
          : undefined,
      } satisfies Prisma.TranscriptReviewTurnWhereInput;
      const [rows, total] = await Promise.all([
        tx.transcriptReviewTurn.findMany({
          where: { ...where, position: { gt: offset } },
          orderBy: { position: "asc" },
          take: query.limit + 1,
          skip: query.skip,
          select: { position: true, turn: true },
        }),
        query.q || query.speaker
          ? tx.transcriptReviewTurn.count({ where })
          : review.turnCount,
      ]);
      const turns = boundedTurns(rows, query.limit, focus);
      return {
        focus,
        next:
          rows.at(-1)?.position === turns.at(-1)?.index
            ? null
            : (turns.at(-1)?.index ?? null),
        overview,
        revision,
        total,
        turns,
      };
    },
    { isolationLevel: "RepeatableRead" }
  );
}

export async function readTranscriptReview(
  meetingId: string,
  orgId: string,
  query: Query
) {
  const page = await read(meetingId, orgId, query);
  if (page || !(await prepare(meetingId, orgId))) {
    return page;
  }
  return await read(meetingId, orgId, query);
}
