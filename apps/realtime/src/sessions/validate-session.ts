import { prisma } from "@larity/db/client";
import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { createRealtimeLogger } from "../logger";

const log = createRealtimeLogger("validate-session");

export async function validateSession(
  sessionId: string,
  userId?: string,
  role?: string,
  ticket?: string
) {
  if (!(userId && ticket) || (role !== "host" && role !== "participant")) {
    return null;
  }
  try {
    const grant = await redis.get(redisKeys.socketTicket(ticket));
    if (grant !== JSON.stringify({ sessionId, userId, role })) {
      return null;
    }
    const runtime = await prisma.meetingRuntime.findUnique({
      where: { sessionId, state: "LIVE" },
      select: {
        meetingId: true,
        meeting: {
          select: {
            client: { select: { orgId: true } },
            participants: {
              where: { userId, role: role === "host" ? "HOST" : "PARTICIPANT" },
              select: { user: { select: { orgId: true } } },
            },
          },
        },
      },
    });
    const orgId = runtime?.meeting.client?.orgId;
    if (!orgId || runtime?.meeting.participants[0]?.user?.orgId !== orgId) {
      return null;
    }
    return { orgId, meetingId: runtime.meetingId };
  } catch (error) {
    log.error({ err: error, sessionId }, "Session validation failed");
    return null;
  }
}
