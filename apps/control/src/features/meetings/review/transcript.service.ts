import { isPrismaError, PrismaErrorCode } from "../../../lib/errors";
import { prisma } from "../../../lib/prisma";
import { meetingAccess } from "../meeting-access";
import type {
  CreateTranscriptInput,
  UpdateTranscriptInput,
} from "./transcript.validator";

const metadata = {
  meeting: { select: { id: true, title: true, clientId: true } },
};

export const TranscriptService = {
  async create(data: CreateTranscriptInput, actorId: string | undefined) {
    const { meetingId, ...fields } = data;
    const access = await meetingAccess(meetingId, actorId);
    if (!(access?.canManage && access.reviewScope)) {
      return null;
    }
    try {
      return await prisma.transcript.create({
        data: { ...fields, meeting: { connect: access.reviewScope } },
        include: metadata,
      });
    } catch (e) {
      if (isPrismaError(e) && e.code === PrismaErrorCode.UNIQUE_CONSTRAINT) {
        throw new Error("Transcript already exists for this meeting");
      }
      throw e;
    }
  },

  async findByMeeting(meetingId: string, actorId: string | undefined) {
    const access = await meetingAccess(meetingId, actorId);
    if (!access?.reviewScope) {
      return null;
    }
    return prisma.transcript.findUnique({
      where: { meetingId, meeting: access.reviewScope },
      include: metadata,
    });
  },

  async update(
    meetingId: string,
    data: UpdateTranscriptInput,
    actorId: string | undefined
  ) {
    const access = await meetingAccess(meetingId, actorId);
    if (!(access?.canManage && access.reviewScope)) {
      return null;
    }
    return prisma.transcript.update({
      where: { meetingId, meeting: access.reviewScope },
      data,
      include: metadata,
    });
  },

  async delete(meetingId: string, actorId: string | undefined) {
    const access = await meetingAccess(meetingId, actorId);
    if (!(access?.canManage && access.reviewScope)) {
      return null;
    }
    return prisma.transcript.delete({
      where: { meetingId, meeting: access.reviewScope },
    });
  },
};
