import { randomUUID } from "node:crypto";
import {
  checkAdmission,
  MeetingCapacityError,
  requestDrain,
  reserveMeeting,
} from "@larity/db/meeting-runtime";
import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { prisma } from "../../../lib/prisma";
import { deleteEmptyMeeting } from "../meeting-deletion";
import { MeetingSessionError } from "./meeting-session.errors";
import type {
  ActiveSession,
  EndSessionInput,
  SessionStatus,
  SessionStatusResponse,
  StartAdhocSessionInput,
  StartSessionInput,
  StartSessionResponse,
} from "./meeting-session.validator";

import { SESSION_TTL, SOCKET_TICKET_TTL } from "./session-constants";
import { preloadContext } from "./session-context";
import { registerAttendee } from "./session-membership";
import {
  getSessionStatus,
  isValidSession,
  requireSessionHost,
  updateSessionActivity,
} from "./session-status.service";

function admissionFailure(error: unknown): never {
  if (error instanceof MeetingCapacityError) {
    throw new MeetingSessionError(
      "New meetings are temporarily unavailable. Please retry later.",
      "CAPACITY_UNAVAILABLE"
    );
  }
  throw error;
}

// Do not recreate an expired hash or mutate a replacement session.
const currentHostHash = `
local row=redis.call("HMGET",KEYS[1],"sessionId","meetingId","userId","status")
if row[1]~=ARGV[1] or row[2]~=ARGV[2] or row[3]~=ARGV[3] then return 0 end
`;
function liveStatus(status: string | null | undefined) {
  return (
    status === "initializing" || status === "active" || status === "paused"
  );
}
const REALTIME_WS_URL = process.env.REALTIME_WS_URL || "ws://localhost:3001";

interface SessionData {
  lastActivityAt: number;
  meetingId: string;
  metadata?: Record<string, string>;
  sessionId: string;
  startedAt: number;
  status: SessionStatus;
  userId: string;
  utteranceCount: number;
}

async function socketUrl(
  sessionId: string,
  userId: string,
  role: "host" | "participant"
) {
  const ticket = randomUUID();
  await redis.set(
    redisKeys.socketTicket(ticket),
    JSON.stringify({ sessionId, userId, role }),
    "EX",
    SOCKET_TICKET_TTL
  );
  const url = new URL(REALTIME_WS_URL);
  url.search = new URLSearchParams({
    sessionId,
    userId,
    role,
    ticket,
  }).toString();
  return url.toString();
}

async function advertise(
  meetingId: string,
  sessionId: string,
  userId: string,
  now: number
): Promise<StartSessionResponse> {
  const websocketUrl = await socketUrl(sessionId, userId, "host");
  await redis.set(
    redisKeys.meetingToSession(meetingId),
    sessionId,
    "EX",
    SESSION_TTL
  );

  await redis.sadd(redisKeys.activeSessions(), sessionId);
  return {
    sessionId,
    meetingId,
    status: "initializing",
    websocketUrl,
    createdAt: now,
    allowNameCustomization: true,
  };
}
export const meetingSessionService = {
  async start(
    input: StartSessionInput,
    _userId: string
  ): Promise<StartSessionResponse> {
    const { meetingId, metadata } = input;

    const meeting = await prisma.meeting.findUnique({
      where: { id: meetingId },
      select: {
        id: true,
        clientId: true,
        status: true,
        participants: {
          where: { role: "HOST" },
          select: { userId: true, role: true },
        },
        runtime: { select: { state: true, sessionId: true, owner: true } },
        title: true,
        agenda: true,
        client: {
          select: {
            id: true,
            name: true,
            orgId: true,
            org: {
              select: {
                settings: true,
              },
            },
          },
        },
      },
    });

    if (!meeting) {
      throw new MeetingSessionError("Meeting not found", "MEETING_NOT_FOUND");
    }

    const user = await prisma.user.findUnique({
      where: { id: _userId },
      select: { orgId: true },
    });
    if (
      !user?.orgId ||
      user.orgId !== meeting.client?.orgId ||
      !meeting.participants.some(
        (p) => p.userId === _userId && p.role === "HOST"
      )
    ) {
      throw new MeetingSessionError(
        "Only an eligible host can start this meeting",
        "UNAUTHORIZED"
      );
    }

    if (
      meeting.status === "LIVE" &&
      meeting.runtime?.state === "LIVE" &&
      meeting.runtime.owner === "awaiting-host" &&
      meeting.runtime.sessionId
    ) {
      const sessionId = meeting.runtime.sessionId;
      const prior = await redis.hgetall(redisKeys.meetingSession(sessionId));
      if (
        prior.sessionId !== sessionId ||
        prior.userId !== _userId ||
        prior.meetingId !== meetingId ||
        prior.status !== "initializing" ||
        !Number.isSafeInteger(Number(prior.startedAt)) ||
        Number(prior.startedAt) <= 0
      ) {
        throw new MeetingSessionError(
          "Reservation belongs to another host",
          "UNAUTHORIZED"
        );
      }
      return await advertise(
        meetingId,
        sessionId,
        _userId,
        Number(prior.startedAt)
      );
    }
    if (meeting.status !== "SCHEDULED") {
      throw new MeetingSessionError(
        `Cannot start session: meeting is ${meeting.status}`,
        "INVALID_MEETING_STATUS"
      );
    }

    await checkAdmission().catch(admissionFailure);
    const sessionId = randomUUID();
    const now = Date.now();

    if (!meeting.client) {
      throw new MeetingSessionError(
        "Meeting has no linked client",
        "SESSION_CORRUPTED"
      );
    }

    const sessionKey = redisKeys.meetingSession(sessionId);
    const configKey = redisKeys.sessionConfig(sessionId);
    let reserving = false;
    try {
      await preloadContext({
        sessionId,
        meetingId,
        clientId: meeting.clientId,
        clientName: meeting.client.name,
        orgId: meeting.client.orgId,
        orgSettings: meeting.client.org?.settings,
        agenda: meeting.agenda,
      }).catch((error: unknown) => {
        throw new MeetingSessionError(
          error instanceof Error
            ? error.message
            : "Failed to preload session context",
          "CONTEXT_PRELOAD_FAILED"
        );
      });

      const sessionData: SessionData = {
        sessionId,
        meetingId,
        userId: _userId,
        status: "initializing",
        startedAt: now,
        lastActivityAt: now,
        utteranceCount: 0,
        metadata: metadata as Record<string, string> | undefined,
      };

      await redis.hset(sessionKey, this.serializeSession(sessionData));
      await redis.expire(sessionKey, SESSION_TTL);

      await redis.hset(configKey, "allowNameCustomization", "true");
      await redis.expire(configKey, SESSION_TTL);

      reserving = true;
      const started = await reserveMeeting(
        { meetingId, orgId: meeting.client.orgId },
        _userId,
        sessionId
      );
      reserving = false;
      if (!started) {
        throw new MeetingSessionError(
          "Meeting already started",
          "SESSION_EXISTS"
        );
      }
    } catch (error) {
      // Losing the database response can mean a committed reservation.
      // Keep its expiring keys so the assigned host can retry publication.
      if (!reserving || error instanceof MeetingCapacityError) {
        await redis
          .del(sessionKey, configKey, redisKeys.meetingContext(sessionId))
          .catch(() => undefined);
      }
      return admissionFailure(error);
    }
    // After reservation the winning host must be able to repair publication.
    return await advertise(meetingId, sessionId, _userId, now);
  },

  async startAdhoc(
    input: StartAdhocSessionInput,
    userId: string
  ): Promise<StartSessionResponse> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { orgId: true },
    });

    if (!user?.orgId) {
      throw new MeetingSessionError(
        "User must belong to an organization to start meetings",
        "UNAUTHORIZED"
      );
    }

    const client = await prisma.client.findUnique({
      where: { id: input.clientId },
      select: { id: true, orgId: true },
    });

    if (!client) {
      throw new MeetingSessionError("Client not found", "CLIENT_NOT_FOUND");
    }

    if (client.orgId !== user.orgId) {
      throw new MeetingSessionError(
        "Unauthorized to start a meeting for this client",
        "UNAUTHORIZED"
      );
    }

    await checkAdmission().catch(admissionFailure);
    const trimmedDescription = input.description?.trim();
    const trimmedAgenda = input.agenda?.trim();

    const meeting = await prisma.meeting.create({
      data: {
        clientId: input.clientId,
        title: input.title?.trim() || "Untitled meeting",
        ...(trimmedDescription ? { description: trimmedDescription } : {}),
        ...(trimmedAgenda ? { agenda: trimmedAgenda } : {}),
        status: "SCHEDULED",
        scheduledAt: input.scheduledAt ?? new Date(),
        participants: { create: { userId, role: "HOST" } },
      },
      select: { id: true },
    });

    try {
      return await this.start(
        { meetingId: meeting.id, metadata: input.metadata },
        userId
      );
    } catch (error) {
      if (
        error instanceof MeetingSessionError &&
        error.code === "CAPACITY_UNAVAILABLE"
      ) {
        await deleteEmptyMeeting({ id: meeting.id, status: "SCHEDULED" });
      }
      throw error;
    }
  },

  async end(
    input: EndSessionInput,
    _userId: string
  ): Promise<{ success: boolean; meetingId: string }> {
    const { sessionId, reason } = input;

    const { meetingId, state, status } = await requireSessionHost(
      sessionId,
      _userId
    );
    if (state === "DRAINING" && status === "ending") {
      return { success: true, meetingId };
    }
    if (!(await requestDrain(meetingId, sessionId, _userId))) {
      throw new MeetingSessionError(
        "Session no longer belongs to this host",
        "UNAUTHORIZED"
      );
    }
    await redis.eval(
      `${currentHostHash}
      redis.call("HSET",KEYS[1],"status","ending","endedAt",ARGV[4],"endReason",ARGV[5])
      return 1`,
      1,
      redisKeys.meetingSession(sessionId),
      sessionId,
      meetingId,
      _userId,
      Date.now().toString(),
      reason || "user_ended"
    );
    return { success: true, meetingId };
  },

  getStatus: getSessionStatus,
  updateActivity: updateSessionActivity,
  isValidSession,

  async join(
    sessionId: string,
    userId: string
  ): Promise<{
    success: boolean;
    sessionId: string;
    meetingId: string;
    role: "host" | "participant";
    websocketUrl: string;
    joinedAt: number;
    allowNameCustomization: boolean;
  }> {
    const sessionKey = redisKeys.meetingSession(sessionId);
    const sessionData = await redis.hgetall(sessionKey);

    if (!sessionData || Object.keys(sessionData).length === 0) {
      throw new MeetingSessionError("Session not found", "SESSION_NOT_FOUND");
    }

    if (sessionData.status === "ending" || sessionData.status === "ended") {
      throw new MeetingSessionError("Session has ended", "SESSION_ENDED");
    }

    const meetingId = sessionData.meetingId;
    if (!meetingId) {
      throw new MeetingSessionError(
        "Session corrupted: missing meetingId",
        "SESSION_CORRUPTED"
      );
    }

    if (
      sessionData.sessionId !== sessionId ||
      !sessionData.userId ||
      !liveStatus(sessionData.status)
    ) {
      throw new MeetingSessionError("Invalid session identity", "UNAUTHORIZED");
    }
    const isHost = sessionData.userId === userId;
    const responseRole = isHost ? "host" : "participant";
    await registerAttendee(sessionId, meetingId, userId, isHost);
    const participantsKey = redisKeys.sessionParticipants(sessionId);
    await redis.sadd(participantsKey, userId);
    await redis.expire(participantsKey, SESSION_TTL);

    const configKey = redisKeys.sessionConfig(sessionId);
    const configData = await redis.hget(configKey, "allowNameCustomization");
    const allowNameCustomization = configData !== "false";

    const websocketUrl = await socketUrl(sessionId, userId, responseRole);

    return {
      success: true,
      sessionId,
      meetingId,
      role: responseRole,
      websocketUrl,
      joinedAt: Date.now(),
      allowNameCustomization,
    };
  },

  async getActiveForOrg(userId: string): Promise<ActiveSession[]> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { orgId: true },
    });

    if (!user?.orgId) {
      return [];
    }

    const meetings = await prisma.meeting.findMany({
      where: {
        status: "LIVE",
        runtime: { state: "LIVE" },
        client: {
          orgId: user.orgId,
          org: { users: { some: { id: userId } } },
        },
      },
      select: {
        id: true,
        title: true,
        clientId: true,
        startedAt: true,
        runtime: { select: { sessionId: true } },
        client: {
          select: {
            name: true,
          },
        },
        participants: {
          where: {
            role: "HOST",
            user: { orgId: user.orgId },
          },
          select: {
            userId: true,
            user: {
              select: {
                name: true,
              },
            },
          },
        },
      },
      orderBy: {
        startedAt: "desc",
      },
    });

    const activeSessions = await Promise.all(
      meetings.map(async (meeting) => {
        const sessionId = await redis.get(
          redisKeys.meetingToSession(meeting.id)
        );
        if (!sessionId || meeting.runtime?.sessionId !== sessionId) {
          return null;
        }

        const [sid, mid, hostId, status] = await redis.hmget(
          redisKeys.meetingSession(sessionId),
          "sessionId",
          "meetingId",
          "userId",
          "status"
        );
        const host = meeting.participants.find(
          (p) => p.userId && p.userId === hostId
        );
        if (
          !host ||
          sid !== sessionId ||
          mid !== meeting.id ||
          !liveStatus(status)
        ) {
          return null;
        }

        const [participantCount, configData] = await Promise.all([
          redis.scard(redisKeys.sessionParticipants(sessionId)),
          redis.hget(
            redisKeys.sessionConfig(sessionId),
            "allowNameCustomization"
          ),
        ]);

        return {
          sessionId,
          meetingId: meeting.id,
          title: meeting.title,
          clientId: meeting.clientId,
          clientName: meeting.client.name,
          hostUserId: host.userId,
          hostName: host.user?.name ?? null,
          startedAt: meeting.startedAt ? meeting.startedAt.getTime() : null,
          participantCount: participantCount + 1,
          allowNameCustomization: configData !== "false",
        } satisfies ActiveSession;
      })
    );

    return activeSessions.filter(
      (session): session is ActiveSession => session !== null
    );
  },

  async updateConfig(
    sessionId: string,
    userId: string,
    config: { allowNameCustomization: boolean }
  ): Promise<void> {
    const { meetingId, state, status } = await requireSessionHost(
      sessionId,
      userId
    );
    if (state !== "LIVE" || status === "ending") {
      throw new MeetingSessionError("Session is ending", "SESSION_ENDING");
    }
    const updated = await redis.eval(
      `${currentHostHash}
      if row[4]~="active" and row[4]~="initializing" and row[4]~="paused" then return 0 end
      local ttl=redis.call("PTTL",KEYS[1])
      if ttl<=0 then return 0 end
      redis.call("HSET",KEYS[2],"allowNameCustomization",ARGV[4])
      redis.call("PEXPIRE",KEYS[2],ttl)
      return 1`,
      2,
      redisKeys.meetingSession(sessionId),
      redisKeys.sessionConfig(sessionId),
      sessionId,
      meetingId,
      userId,
      config.allowNameCustomization ? "true" : "false"
    );
    if (updated !== 1) {
      throw new MeetingSessionError("Session not found", "SESSION_NOT_FOUND");
    }
  },

  async getByMeetingId(
    meetingId: string,
    userId: string | undefined
  ): Promise<SessionStatusResponse | null> {
    const sessionId = await redis.get(redisKeys.meetingToSession(meetingId));
    if (!sessionId) {
      return null;
    }
    const result = await this.getStatus(sessionId, userId);
    return result?.meetingId === meetingId ? result : null;
  },

  serializeSession(data: SessionData): Record<string, string> {
    return {
      sessionId: data.sessionId,
      meetingId: data.meetingId,
      userId: data.userId,
      status: data.status,
      startedAt: data.startedAt.toString(),
      lastActivityAt: data.lastActivityAt.toString(),
      utteranceCount: data.utteranceCount.toString(),
      ...(data.metadata && { metadata: JSON.stringify(data.metadata) }),
    };
  },
};
