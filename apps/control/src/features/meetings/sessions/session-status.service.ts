import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { prisma } from "../../../lib/prisma";
import { MeetingSessionError } from "./meeting-session.errors";
import {
  SessionStatus,
  type SessionStatusResponse,
} from "./meeting-session.validator";
import { SESSION_TTL } from "./session-constants";

type SessionReader = Pick<typeof redis, "hgetall">;

// A Redis hash identifies a candidate session. Only its current runtime,
// organization and roster can authorize the caller.
async function sessionGrant(
  sessionId: string,
  userId: string | undefined,
  reader: SessionReader
) {
  if (!userId) {
    return;
  }
  const data = await reader.hgetall(redisKeys.meetingSession(sessionId));
  const status = SessionStatus.safeParse(data?.status);
  if (
    !data ||
    data.sessionId !== sessionId ||
    !data.userId ||
    !data.meetingId ||
    !status.success
  ) {
    return;
  }
  const ids = [data.userId, userId];
  const runtime = await prisma.meetingRuntime.findUnique({
    where: { sessionId, meetingId: data.meetingId },
    select: {
      sessionId: true,
      state: true,
      meetingId: true,
      meeting: {
        select: {
          client: { select: { orgId: true } },
          participants: {
            where: { userId: { in: ids } },
            select: {
              userId: true,
              role: true,
              user: { select: { orgId: true } },
            },
          },
        },
      },
    },
  });
  if (
    !runtime ||
    runtime.sessionId !== sessionId ||
    runtime.meetingId !== data.meetingId ||
    (runtime.state !== "LIVE" && runtime.state !== "DRAINING")
  ) {
    return;
  }
  const { client, participants } = runtime.meeting;
  const sameOrg = participants.filter(
    (p) => p.user?.orgId && p.user.orgId === client.orgId
  );
  const owner = sameOrg.find(
    (p) => p.userId === data.userId && p.role === "HOST"
  );
  const actor = sameOrg.find((p) => p.userId === userId);
  if (!(owner && actor) || (actor !== owner && actor.role !== "PARTICIPANT")) {
    return;
  }
  return {
    data,
    meetingId: runtime.meetingId,
    status: status.data,
    state: runtime.state,
    role: actor === owner ? "host" : "participant",
  };
}

export async function getSessionStatus(
  sessionId: string,
  userId: string | undefined,
  reader: SessionReader = redis
): Promise<SessionStatusResponse | null> {
  const grant = await sessionGrant(sessionId, userId, reader);
  if (!grant) {
    return null;
  }
  const { data, status, state } = grant;
  const startedAt = Number(data.startedAt);
  if (!Number.isSafeInteger(startedAt) || startedAt <= 0) {
    return null;
  }
  return {
    sessionId,
    meetingId: grant.meetingId,
    status: state === "DRAINING" ? "ending" : status,
    startedAt,
    duration: Date.now() - startedAt,
    utteranceCount: Number.parseInt(data.utteranceCount || "0", 10),
    lastActivityAt: data.lastActivityAt
      ? Number.parseInt(data.lastActivityAt, 10)
      : undefined,
  };
}
export async function requireSessionHost(sessionId: string, userId: string) {
  const grant = await sessionGrant(sessionId, userId, redis);
  if (grant?.role !== "host") {
    throw new MeetingSessionError(
      "Only the current host may manage this session",
      "UNAUTHORIZED"
    );
  }
  return {
    meetingId: grant.meetingId,
    status: grant.status,
    state: grant.state,
  };
}

export async function isValidSession(
  sessionId: string,
  userId?: string,
  role?: "host" | "participant",
  reader: SessionReader = redis
): Promise<boolean> {
  if (!role) {
    return false;
  }
  const grant = await sessionGrant(sessionId, userId, reader);
  return (
    grant?.state === "LIVE" && grant.status !== "ending" && grant.role === role
  );
}
export async function updateSessionActivity(sessionId: string): Promise<void> {
  const sessionKey = redisKeys.meetingSession(sessionId);
  const configKey = redisKeys.sessionConfig(sessionId);
  await redis.hset(sessionKey, {
    lastActivityAt: Date.now().toString(),
    status: "active",
  });
  await redis.hincrby(sessionKey, "utteranceCount", 1);
  await redis.expire(sessionKey, SESSION_TTL);
  await redis.expire(configKey, SESSION_TTL);
}
