import {
  type ReviewTurn,
  type TranscriptOverview,
  type TranscriptReviewSlice,
  transcriptPageLimit,
} from "@larity/contracts/transcript";
import { Prisma } from "@larity/db/prisma";
import { prepareTranscriptReview } from "@larity/db/transcript-review";
import { z } from "zod";
import { prisma } from "../../../lib/prisma";

export const transcriptReviewQuery = z.object({
  after: z.coerce.number().int().min(-1).max(2_147_483_647).default(-1),
  count: z.literal("omit").optional(),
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

async function prepare(meetingId: string, orgId: string, userId: string) {
  return await prisma.$transaction(
    async (tx) => {
      const [source] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT t.id FROM transcripts t
      JOIN meetings m ON t."meetingId" = m.id
      JOIN clients c ON m."clientId" = c.id
      WHERE m.id = ${meetingId} AND c."orgId" = ${orgId}
      AND EXISTS (SELECT 1 FROM meeting_participants p WHERE p."meetingId" = m.id AND p."userId" = ${userId})
      AND EXISTS (SELECT 1 FROM users u WHERE u.id = ${userId} AND u."orgId" = c."orgId")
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

// Select the page from row sizes first. PostgreSQL only sends turn bodies that fit.
async function readPage(
  tx: Prisma.TransactionClient,
  transcriptId: string,
  query: Query,
  offset: number,
  focus: number | null,
  search: string
) {
  const conditions = [
    Prisma.sql`"transcriptId" = ${transcriptId}`,
    Prisma.sql`position > ${offset}`,
  ];
  if (query.speaker) {
    conditions.push(Prisma.sql`speaker = ${query.speaker}`);
  }
  if (search) {
    conditions.push(Prisma.sql`"searchText" LIKE ${`%${search}%`}`);
  }
  return await tx.$queryRaw<
    Array<{ position: number; turn: ReviewTurn; more: boolean }>
  >`
    WITH candidates AS MATERIALIZED (
      SELECT position, COALESCE("byteSize", octet_length(turn::text)) AS bytes
      FROM transcript_review_turns
      WHERE ${Prisma.join(conditions, " AND ")}
      ORDER BY position
      OFFSET ${query.skip ?? 0}
      LIMIT ${query.limit + 1}
    ), numbered AS (
      SELECT position, bytes,
        row_number() OVER (ORDER BY position) AS ordinal,
        sum(bytes) OVER (ORDER BY position) AS running_size
      FROM candidates
    ), start_at AS (
      SELECT COALESCE(
        (SELECT ordinal FROM numbered WHERE position = ${focus}::int
          AND running_size > ${pageBudget}),
        1
      ) AS ordinal
    ), page AS (
      SELECT position, ordinal,
        sum(bytes) OVER (ORDER BY position) AS page_size
      FROM numbered
      WHERE ordinal >= (SELECT ordinal FROM start_at) AND ordinal <= ${query.limit}
    )
    SELECT t.position, t.turn,
      t.position < (SELECT max(position) FROM candidates) AS more
    FROM page p
      JOIN transcript_review_turns t ON t."transcriptId" = ${transcriptId} AND t.position = p.position
    WHERE p.ordinal = (SELECT ordinal FROM start_at) OR p.page_size <= ${pageBudget}
    ORDER BY t.position
  `;
}

async function read(
  meetingId: string,
  orgId: string,
  userId: string,
  query: Query
) {
  return await prisma.$transaction(
    async (tx): Promise<TranscriptReviewSlice | "changed" | null> => {
      const review = await tx.transcriptReview.findFirst({
        where: {
          transcript: {
            meetingId,
            meeting: {
              client: { orgId, org: { users: { some: { id: userId } } } },
              participants: { some: { userId } },
            },
          },
        },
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
      const search = query.q.toLocaleLowerCase().replace(likeSpecial, "\\$&");
      const where = {
        transcriptId,
        speaker: query.speaker || undefined,
        searchText: search ? { contains: search } : undefined,
      } satisfies Prisma.TranscriptReviewTurnWhereInput;
      let total: number | undefined;
      if (query.count !== "omit") {
        total =
          query.q || query.speaker
            ? await tx.transcriptReviewTurn.count({ where })
            : review.turnCount;
      }
      const rows = await readPage(
        tx,
        transcriptId,
        query,
        offset,
        focus,
        search
      );
      const last = rows.at(-1);
      return {
        focus,
        next: last?.more ? last.position : null,
        overview,
        revision,
        total,
        turns: rows.map(({ turn }) => turn),
      };
    },
    { isolationLevel: "RepeatableRead" }
  );
}

export async function readTranscriptReview(
  meetingId: string,
  orgId: string,
  userId: string,
  query: Query
) {
  const page = await read(meetingId, orgId, userId, query);
  if (page || !(await prepare(meetingId, orgId, userId))) {
    return page;
  }
  return await read(meetingId, orgId, userId, query);
}
