import { prisma } from "@larity/db/client";
import { redisKeys } from "@larity/db/redis/keys";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { PreloadedContextPayload } from "./types";

type Scope = Pick<
  PreloadedContextPayload,
  "sessionId" | "meetingId" | "clientId" | "orgId"
>;
const point = z.object({
  id: z.string(),
  content: z.string(),
  createdAt: z.number(),
});
const strings = z.array(z.string());
const originalContext = z.object({
  version: z.literal(1),
  loadedAt: z.number(),
  sessionId: z.string(),
  meetingId: z.string(),
  orgId: z.string(),
  clientId: z.string(),
  openDecisions: z.array(point.extend({ title: z.string(), tags: strings })),
  knownConstraints: z.array(point),
  priorCommitments: z.array(point),
  clientNameList: strings,
  calendarAgendaItems: strings,
  keywordBlocklists: strings,
  activePolicyGuardrails: z.array(
    z.object({
      id: z.string(),
      clientId: z.string().nullable(),
      description: z.string(),
      name: z.string(),
      ruleType: z.string(),
      severity: z.string(),
      keywords: strings,
      pattern: z.string().nullable(),
      isActive: z.boolean().optional(),
    })
  ),
});

export function parseMeetingContext(
  text: string,
  scope: Scope
): PreloadedContextPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Unreadable meeting context");
  }
  const { data } = originalContext.safeParse(parsed);
  if (
    !data ||
    data.sessionId !== scope.sessionId ||
    data.meetingId !== scope.meetingId ||
    data.orgId !== scope.orgId ||
    data.clientId !== scope.clientId ||
    data.activePolicyGuardrails.some(
      (rule) =>
        rule.isActive === false ||
        (rule.clientId !== null && rule.clientId !== scope.clientId)
    )
  ) {
    // Reject the entire entry. Aggregated keywords can also contain foreign rules.
    throw new Error("Invalid or mismatched meeting context");
  }
  return data;
}

export async function loadMeetingContext(
  redis: Pick<Redis, "get">,
  sessionId: string
) {
  const text = await redis.get(redisKeys.meetingContext(sessionId));
  if (text === null) {
    return null;
  }
  const runtime = await prisma.meetingRuntime.findUnique({
    where: { sessionId },
    select: {
      meetingId: true,
      meeting: {
        select: { clientId: true, client: { select: { orgId: true } } },
      },
    },
  });
  if (!runtime) {
    throw new Error("Missing meeting scope");
  }
  return parseMeetingContext(text, {
    sessionId,
    meetingId: runtime.meetingId,
    clientId: runtime.meeting.clientId,
    orgId: runtime.meeting.client.orgId,
  });
}
