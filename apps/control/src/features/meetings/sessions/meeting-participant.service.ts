import { prisma } from "../../../lib/prisma";
import { meetingAccess } from "../meeting-access";
import type {
  CreateMeetingParticipantInput,
  UpdateMeetingParticipantInput,
} from "./meeting-participant.validator";
import { prepareRemoval } from "./session-membership";

const profile = { select: { id: true, name: true, email: true } };

async function participant(
  id: string,
  actorId: string | undefined,
  attendanceOnly = false
) {
  const target = await prisma.meetingParticipant.findUnique({
    where: { id },
    select: { id: true, meetingId: true, userId: true, role: true },
  });
  if (!target) {
    return null;
  }
  const access = await meetingAccess(target.meetingId, actorId);
  const self = attendanceOnly && target.userId === actorId;
  if (!(access && (access.canManage || self))) {
    return null;
  }
  return {
    target,
    access,
    where: {
      id,
      meeting: access.rosterScope,
      role: target.role,
      userId: target.userId,
    },
  };
}

export const MeetingParticipantService = {
  async create(
    data: CreateMeetingParticipantInput,
    actorId: string | undefined
  ) {
    const access = await meetingAccess(data.meetingId, actorId);
    if (
      !access?.canManage ||
      (data.role === "HOST" && (!data.userId || access.liveSession))
    ) {
      return null;
    }
    if (data.userId) {
      const invited = await prisma.user.findUnique({
        where: { id: data.userId },
        select: { orgId: true },
      });
      if (invited?.orgId !== access.orgId) {
        return null;
      }
    }
    const { meetingId: _, userId, ...guest } = data;
    return prisma.meetingParticipant.create({
      data: {
        ...guest,
        meeting: { connect: access.rosterScope },
        user: userId
          ? { connect: { id: userId, orgId: access.orgId } }
          : undefined,
      },
      include: { user: userId ? profile : false },
    });
  },
  async findByMeeting(meetingId: string, actorId: string | undefined) {
    const access = await meetingAccess(meetingId, actorId);
    if (!access) {
      return null;
    }
    return prisma.meetingParticipant.findMany({
      where: { meetingId, meeting: access.scope },
      include: { user: profile },
      orderBy: { role: "asc" },
    });
  },
  async update(
    id: string,
    data: UpdateMeetingParticipantInput,
    actorId: string | undefined
  ) {
    const entry = await participant(id, actorId);
    if (!entry) {
      return null;
    }
    const { target, access, where } = entry;
    const roleChange = data.role && data.role !== target.role;
    if (
      roleChange &&
      ((data.role === "HOST" &&
        (!target.userId || target.role === "OBSERVER")) ||
        (access.liveSession &&
          (data.role === "HOST" || target.role === "HOST")))
    ) {
      return null;
    }
    const notify =
      roleChange &&
      data.role === "OBSERVER" &&
      access.liveSession &&
      target.userId
        ? await prepareRemoval(
            access.liveSession,
            target.meetingId,
            target.userId
          )
        : undefined;
    const updated = await prisma.meetingParticipant.update({
      where:
        data.role === "HOST"
          ? { ...where, user: { orgId: access.orgId } }
          : where,
      data,
      include: { user: profile },
    });
    await notify?.();
    return updated;
  },
  async markAttended(id: string, actorId: string | undefined) {
    const entry = await participant(id, actorId, true);
    if (!entry) {
      return null;
    }
    return prisma.meetingParticipant.update({
      where: entry.where,
      data: { attendedAt: new Date() },
    });
  },
  async remove(id: string, actorId: string | undefined) {
    const entry = await participant(id, actorId);
    if (!entry) {
      return null;
    }
    const { target, access, where } = entry;
    if (access.liveSession && target.role === "HOST") {
      return null;
    }
    const notify =
      access.liveSession && target.userId
        ? await prepareRemoval(
            access.liveSession,
            target.meetingId,
            target.userId
          )
        : undefined;
    const removed = await prisma.meetingParticipant.delete({ where });
    await notify?.();
    return removed;
  },
};
