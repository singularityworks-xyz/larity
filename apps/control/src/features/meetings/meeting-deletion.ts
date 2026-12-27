import { Prisma } from "@larity/db/prisma";
import { prisma } from "../../lib/prisma";

export function deleteEmptyMeeting(
  scope: Prisma.MeetingWhereInput & { id: string }
) {
  return prisma.$transaction(
    async (tx) => {
      // Referencing inserts take a key-share lock. Lock the meeting first so
      // the following statement also sees any records they just committed.
      const [locked] = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM meetings WHERE id=${scope.id} FOR UPDATE`;
      if (!locked) {
        return false;
      }
      const { count } = await tx.meeting.deleteMany({
        where: {
          id: scope.id,
          AND: [scope],
          status: { in: ["SCHEDULED", "CANCELLED"] },
          startedAt: null,
          endedAt: null,
          runtime: null,
          transcript: null,
          utterances: { none: {} },
          summary: { equals: Prisma.DbNull },
          speakerMappings: { equals: Prisma.DbNull },
          // These four links use ON DELETE SET NULL. Losing their meeting
          // would expose private evidence as ordinary client records.
          decisions: { none: {} },
          tasks: { none: {} },
          importantPoints: { none: {} },
          openQuestions: { none: {} },
        },
      });
      return count === 1;
    },
    { isolationLevel: "ReadCommitted" }
  );
}
