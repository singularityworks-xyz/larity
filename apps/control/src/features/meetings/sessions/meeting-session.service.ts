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

import { SESSION_TTL } from "./session-constants";
import { preloadContext } from "./session-context";
import {
  getSessionStatus,
  isValidSession,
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
    SESSION_TTL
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
        participants: { where: { role: "HOST" }, select: { userId: true } },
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
      (meeting.participants.length &&
        !meeting.participants.some((p) => p.userId === _userId))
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
      if (prior.userId !== _userId || prior.meetingId !== meetingId) {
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

    try {
      await preloadContext({
        sessionId,
        meetingId,
        clientId: meeting.clientId,
        clientName: meeting.client.name,
        orgId: meeting.client.orgId,
        orgSettings: meeting.client.org?.settings,
        agenda: meeting.agenda,
      });
    } catch (error) {
      throw new MeetingSessionError(
        error instanceof Error
          ? error.message
          : "Failed to preload session context",
        "CONTEXT_PRELOAD_FAILED"
      );
    }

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

    const sessionKey = redisKeys.meetingSession(sessionId);
    await redis.hset(sessionKey, this.serializeSession(sessionData));
    await redis.expire(sessionKey, SESSION_TTL);

    const configKey = redisKeys.sessionConfig(sessionId);
    await redis.hset(configKey, "allowNameCustomization", "true");
    await redis.expire(configKey, SESSION_TTL);

    const started = await reserveMeeting(
      { meetingId, orgId: meeting.client.orgId },
      _userId,
      sessionId
    ).catch(async (error: unknown) => {
      if (error instanceof MeetingCapacityError) {
        await redis
          .del(sessionKey, configKey, redisKeys.meetingContext(sessionId))
          .catch(() => undefined);
      }
      return admissionFailure(error);
    });
    if (!started) {
      throw new MeetingSessionError(
        "Meeting already started",
        "SESSION_EXISTS"
      );
    }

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
        await prisma.meeting.deleteMany({
          where: { id: meeting.id, status: "SCHEDULED", runtime: null },
        });
      }
      throw error;
    }
  },

  async end(
    input: EndSessionInput,
    _userId: string
  ): Promise<{ success: boolean; meetingId: string }> {
    const { sessionId, reason } = input;

    const sessionKey = redisKeys.meetingSession(sessionId);
    const sessionData = await redis.hgetall(sessionKey);

    if (!sessionData || Object.keys(sessionData).length === 0) {
      throw new MeetingSessionError("Session not found", "SESSION_NOT_FOUND");
    }

    const { meetingId, status } = sessionData;

    if (!meetingId) {
      throw new MeetingSessionError(
        "Session data corrupted",
        "SESSION_CORRUPTED"
      );
    }

    if (sessionData.userId !== _userId) {
      throw new MeetingSessionError(
        "Only the host can end the meeting",
        "UNAUTHORIZED"
      );
    }
    if (status === "ending") {
      return { success: true, meetingId };
    }
    await requestDrain(meetingId, sessionId);
    await redis.hset(sessionKey, "status", "ending");
    await redis.hset(sessionKey, "endedAt", Date.now().toString());
    await redis.hset(sessionKey, "endReason", reason || "user_ended");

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

    const meeting = await prisma.meeting.findUnique({
      where: { id: meetingId },
      include: { client: { select: { orgId: true } } },
    });

    if (!meeting) {
      throw new MeetingSessionError("Meeting not found", "MEETING_NOT_FOUND");
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { orgId: true },
    });

    if (!user?.orgId || user.orgId !== meeting.client?.orgId) {
      throw new MeetingSessionError(
        "Unauthorized to join this meeting",
        "UNAUTHORIZED"
      );
    }

    const isHost = sessionData.userId === userId;
    const resolvedRole = isHost ? "HOST" : "PARTICIPANT";
    const responseRole = isHost ? "host" : "participant";

    await prisma.meetingParticipant.upsert({
      where: {
        meetingId_userId: {
          meetingId,
          userId,
        },
      },
      update: {
        role: resolvedRole,
        attendedAt: new Date(),
      },
      create: {
        meetingId,
        userId,
        role: resolvedRole,
        attendedAt: new Date(),
      },
    });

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
        client: {
          orgId: user.orgId,
        },
      },
      select: {
        id: true,
        title: true,
        clientId: true,
        startedAt: true,
        client: {
          select: {
            name: true,
          },
        },
        participants: {
          where: {
            role: "HOST",
          },
          orderBy: {
            attendedAt: "asc",
          },
          take: 1,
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
        if (!sessionId) {
          return null;
        }

        const participantCount = await redis.scard(
          redisKeys.sessionParticipants(sessionId)
        );

        const configData = await redis.hget(
          redisKeys.sessionConfig(sessionId),
          "allowNameCustomization"
        );

        const host = meeting.participants[0];

        return {
          sessionId,
          meetingId: meeting.id,
          title: meeting.title,
          clientId: meeting.clientId,
          clientName: meeting.client.name,
          hostUserId: host?.userId ?? null,
          hostName: host?.user?.name ?? null,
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
    const sessionKey = redisKeys.meetingSession(sessionId);
    const sessionData = await redis.hgetall(sessionKey);

    if (!sessionData || Object.keys(sessionData).length === 0) {
      throw new MeetingSessionError("Session not found", "SESSION_NOT_FOUND");
    }

    if (sessionData.userId !== userId) {
      throw new MeetingSessionError(
        "Only the host can update session config",
        "UNAUTHORIZED"
      );
    }

    const configKey = redisKeys.sessionConfig(sessionId);
    await redis.hset(
      configKey,
      "allowNameCustomization",
      config.allowNameCustomization ? "true" : "false"
    );
  },

  async getByMeetingId(
    meetingId: string
  ): Promise<SessionStatusResponse | null> {
    const sessionId = await redis.get(redisKeys.meetingToSession(meetingId));
    if (!sessionId) {
      return null;
    }
    return this.getStatus(sessionId);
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
