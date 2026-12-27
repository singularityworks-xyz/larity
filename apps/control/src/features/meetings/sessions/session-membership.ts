import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { isPrismaError, PrismaErrorCode } from "../../../lib/errors";
import { prisma } from "../../../lib/prisma";
import { createControlLogger } from "../../../logger";
import { MeetingSessionError } from "./meeting-session.errors";

const log = createControlLogger("session-membership");
const removedField = (userId: string) => `removed:${userId}`;

// Mark a removal in the existing session hash before deleting membership.
// It survives a session refresh, expires with that session and never creates
// a new hash if the meeting has already closed. A fresh invitation wins.
export async function prepareRemoval(
  sessionId: string,
  meetingId: string,
  userId: string
) {
  const marked = await redis.eval(
    `if redis.call("HGET",KEYS[1],"meetingId")==ARGV[1] then
      redis.call("HSET",KEYS[1],ARGV[2],"1")
      return 1
    end
    return 0`,
    1,
    redisKeys.meetingSession(sessionId),
    meetingId,
    removedField(userId)
  );
  // Only invalidate a socket after the scoped database mutation succeeds.
  // A missed notification is recovered by the realtime membership check.
  return async () => {
    const changed = redis.publish(
      `meeting.membership_changed.${sessionId}`,
      JSON.stringify({ sessionId, userId })
    );
    const results = await Promise.allSettled([
      changed,
      marked === 1
        ? redis.srem(redisKeys.sessionParticipants(sessionId), userId)
        : undefined,
    ]);
    if (results.some((result) => result.status === "rejected")) {
      log.warn(
        { sessionId },
        "Could not refresh all membership caches after removal"
      );
    }
  };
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
  const orgId = user.orgId;
  const active = {
    runtime: { sessionId, state: "LIVE" as const },
    client: { orgId },
  };
  const confirm = async () => {
    try {
      await prisma.meetingParticipant.update({
        where: {
          ...(existing
            ? { id: existing.id, meetingId, userId }
            : { meetingId_userId: { meetingId, userId } }),
          role,
          user: { orgId },
          meeting: active,
        },
        data: { attendedAt: new Date() },
      });
    } catch (error) {
      if (
        isPrismaError(error) &&
        error.code === PrismaErrorCode.RECORD_NOT_FOUND
      ) {
        deny();
      }
      throw error;
    }
  };
  if (existing) {
    if (existing.role !== role) {
      deny();
    }
    return confirm();
  }

  const key = redisKeys.meetingSession(sessionId);
  const field = removedField(userId);
  if (isHost || (await redis.hget(key, field)) === "1") {
    deny();
  }
  try {
    await prisma.$transaction(async (tx) => {
      await tx.meetingParticipant.create({
        data: {
          meeting: { connect: { id: meetingId, ...active } },
          user: { connect: { id: userId, orgId } },
          role: "PARTICIPANT",
          attendedAt: new Date(),
        },
      });
      // A second join could have read an empty roster before a first join
      // committed and was removed. Validate while the new row is still private.
      const [owner, removed] = await redis.hmget(key, "meetingId", field);
      if (owner !== meetingId || removed === "1") {
        deny();
      }
    });
  } catch (error) {
    if (isPrismaError(error)) {
      if (error.code === PrismaErrorCode.RECORD_NOT_FOUND) {
        deny();
      }
      if (error.code === PrismaErrorCode.UNIQUE_CONSTRAINT) {
        // Another request won. Confirm only an existing eligible participant.
        return confirm();
      }
    }
    throw error;
  }
}
