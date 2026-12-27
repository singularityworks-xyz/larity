import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { prisma } from "../../../lib/prisma";
import { MeetingSessionError } from "./meeting-session.errors";

const removedField = (userId: string) => `removed:${userId}`;

// Mark a removal in the existing session hash before deleting membership.
// It survives a session refresh, expires with that session and never creates
// a new hash if the meeting has already closed. A fresh invitation wins.
export async function rememberRemoval(
  sessionId: string,
  meetingId: string,
  userId: string
) {
  await redis.eval(
    `if redis.call("HGET",KEYS[1],"meetingId")==ARGV[1] then
      return redis.call("HSET",KEYS[1],ARGV[2],"1")
    end
    return 0`,
    1,
    redisKeys.meetingSession(sessionId),
    meetingId,
    removedField(userId)
  );
  await redis.srem(redisKeys.sessionParticipants(sessionId), userId);
}

function deny(): never {
  throw new MeetingSessionError(
    "Unauthorized to join this meeting",
    "UNAUTHORIZED"
  );
}

export async function registerAttendee(
  sessionId: string,
  meetingId: string,
  userId: string,
  isHost: boolean
) {
  const [user, meeting] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } }),
    prisma.meeting.findUnique({
      where: { id: meetingId, runtime: { sessionId, state: "LIVE" } },
      select: {
        client: { select: { orgId: true } },
        participants: { where: { userId }, select: { id: true, role: true } },
      },
    }),
  ]);
  if (!meeting) {
    throw new MeetingSessionError("Meeting not found", "MEETING_NOT_FOUND");
  }
  if (!user?.orgId || user.orgId !== meeting.client.orgId) {
    deny();
  }
  const role = isHost ? "HOST" : "PARTICIPANT";
  const existing = meeting.participants[0];
  if (existing) {
    if (existing.role !== role) {
      deny();
    }
    // A concurrent removal, demotion or transfer cannot recreate access.
    await prisma.meetingParticipant.update({
      where: {
        id: existing.id,
        meetingId,
        userId,
        role,
        user: { orgId: user.orgId },
        meeting: {
          runtime: { sessionId, state: "LIVE" },
          client: { orgId: user.orgId },
        },
      },
      data: { attendedAt: new Date() },
    });
    return;
  }
  if (
    isHost ||
    (await redis.hget(
      redisKeys.meetingSession(sessionId),
      removedField(userId)
    )) === "1"
  ) {
    deny();
  }
  // Sessions allow a first join from the same organization. A concurrent
  // invitation or role change must never be overwritten by the join.
  await prisma.meetingParticipant.upsert({
    where: { meetingId_userId: { meetingId, userId }, role: "PARTICIPANT" },
    update: { attendedAt: new Date() },
    create: {
      meeting: {
        connect: {
          id: meetingId,
          runtime: { sessionId, state: "LIVE" },
          client: { orgId: user.orgId },
        },
      },
      user: { connect: { id: userId, orgId: user.orgId } },
      role: "PARTICIPANT",
      attendedAt: new Date(),
    },
  });
}
