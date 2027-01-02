import { z } from "zod";
import { prisma } from "../../../lib/prisma";

const sections = z
  .array(
    z.object({
      heading: z.string().trim().min(1).max(250),
      prose: z.boolean().optional(),
      items: z
        .array(
          z.object({
            label: z.string().trim().min(1),
            detail: z.string().optional(),
            meta: z.string().optional(),
          })
        )
        .min(1),
    })
  )
  .min(1);

export const saveBriefSchema = z.object({
  base: z.number().int().nonnegative(),
  original: sections.optional(),
  sections,
});

export function briefHistory(meetingId: string, orgId: string, userId: string) {
  return prisma.meetingBriefVersion.findMany({
    where: {
      meetingId,
      meeting: {
        client: { orgId, org: { users: { some: { id: userId } } } },
        participants: { some: { userId } },
      },
    },
    orderBy: { version: "desc" },
    select: { version: true, sections: true, createdAt: true },
  });
}

export const briefHistoryQuery = z.object({
  view: z.enum(["latest", "index"]).optional(),
  version: z.coerce.number().int().min(0).max(2_147_483_647).optional(),
});

export function readBriefHistory(
  meetingId: string,
  orgId: string,
  userId: string,
  query: z.infer<typeof briefHistoryQuery>
) {
  const where = {
    meetingId,
    meeting: {
      client: { orgId, org: { users: { some: { id: userId } } } },
      participants: { some: { userId } },
    },
  };
  if (query.version !== undefined || query.view === "latest") {
    return prisma.meetingBriefVersion.findFirst({
      where: { ...where, version: query.version },
      orderBy: { version: "desc" },
      select: { version: true, sections: true, createdAt: true },
    });
  }
  if (query.view === "index") {
    return prisma.meetingBriefVersion.findMany({
      where,
      orderBy: { version: "desc" },
      select: { version: true, createdAt: true },
    });
  }
  return briefHistory(meetingId, orgId, userId);
}

export function saveBrief(
  meetingId: string,
  orgId: string,
  userId: string,
  body: z.infer<typeof saveBriefSchema>
) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT m.id FROM meetings m JOIN clients c ON m."clientId" = c.id
      WHERE m.id = ${meetingId} AND c."orgId" = ${orgId}
      AND EXISTS (SELECT 1 FROM meeting_participants p WHERE p."meetingId" = m.id AND p."userId" = ${userId})
      AND EXISTS (SELECT 1 FROM users u WHERE u.id = ${userId} AND u."orgId" = c."orgId") FOR UPDATE OF m
    `;
    if (!rows.length) {
      return "missing";
    }
    const last = await tx.meetingBriefVersion.findFirst({
      where: { meetingId },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    if ((last?.version ?? 0) !== body.base) {
      return "conflict";
    }
    if (!last) {
      if (!body.original) {
        return "conflict";
      }
      await tx.meetingBriefVersion.create({
        data: { meetingId, version: 0, sections: body.original },
      });
    }
    return tx.meetingBriefVersion.create({
      data: { meetingId, version: body.base + 1, sections: body.sections },
      select: { version: true, sections: true, createdAt: true },
    });
  });
}
