import { prisma } from "../../../lib/prisma";
import type { RecordAccess } from "../record-access";
import type { CreateImportantPointInput } from "./important-point.validator";

export const ImportantPointService = {
  create(access: RecordAccess, data: CreateImportantPointInput) {
    const { clientId, meetingId, speakerId, ...fields } = data;
    return prisma.importantPoint.create({
      data: {
        ...fields,
        ...access.links(clientId, meetingId),
        speaker: access.user(speakerId),
      },
      include: {
        client: { select: { id: true, name: true } },
        meeting: { select: { id: true, title: true } },
        speaker: { select: { id: true, name: true, email: true } },
      },
    });
  },

  findById(access: RecordAccess, id: string) {
    return prisma.importantPoint.findUnique({
      where: { ...access.points, id },
      include: {
        client: { select: { id: true, name: true } },
        meeting: { select: { id: true, title: true } },
        speaker: { select: { id: true, name: true, email: true } },
      },
    });
  },

  findAll(
    access: RecordAccess,
    query?: {
      clientId?: string;
      meetingId?: string;
      speakerId?: string;
      category?: string;
    }
  ) {
    return prisma.importantPoint.findMany({
      where: {
        ...access.points,
        clientId: query?.clientId,
        meetingId: query?.meetingId,
        speakerId: query?.speakerId,
        category: query?.category as
          | "COMMITMENT"
          | "CONSTRAINT"
          | "INSIGHT"
          | "WARNING"
          | "RISK"
          | "OPPORTUNITY"
          | undefined,
      },
      include: {
        client: { select: { id: true, name: true } },
        meeting: { select: { id: true, title: true } },
        speaker: { select: { id: true, name: true, email: true } },
      },
      orderBy: { createdAt: "desc" },
    });
  },

  delete(access: RecordAccess, id: string) {
    return prisma.importantPoint.delete({
      where: { ...access.write, id },
    });
  },
};
