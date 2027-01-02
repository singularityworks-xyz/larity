import { prisma } from "../../lib/prisma";

// Read the actor and live roster from the database. A cached login role
// cannot authorize a manager after an organization transfer or demotion.
export async function meetingAccess(
  meetingId: string,
  actorId: string | undefined
) {
  if (!actorId) {
    return null;
  }
  const [actor, meeting] = await Promise.all([
    prisma.user.findUnique({
      where: { id: actorId },
      select: { orgId: true, role: true },
    }),
    prisma.meeting.findUnique({
      where: { id: meetingId },
      select: {
        client: { select: { orgId: true } },
        runtime: { select: { state: true, sessionId: true } },
        participants: { where: { userId: actorId }, select: { role: true } },
      },
    }),
  ]);
  if (!actor?.orgId || actor.orgId !== meeting?.client.orgId) {
    return null;
  }
  const role = meeting.participants[0]?.role;
  const admin = actor.role === "ADMIN" || actor.role === "OWNER";
  if (!(admin || role)) {
    return null;
  }
  // Reassert the same actor, organization and role on the write itself.
  const scope = {
    id: meetingId,
    client: {
      orgId: actor.orgId,
      org: { users: { some: { id: actorId, role: actor.role } } },
    },
    ...(!admin && role
      ? { participants: { some: { userId: actorId, role } } }
      : {}),
  };
  return {
    scope,
    // A scheduled edit must not modify a live host or another session.
    rosterScope: { ...scope, runtime: meeting.runtime },
    // Organization management privileges alone do not confer review access.
    reviewScope: role
      ? { ...scope, participants: { some: { userId: actorId, role } } }
      : null,
    orgId: actor.orgId,
    canManage: admin || role === "HOST",
    liveSession:
      meeting.runtime?.state === "LIVE" ? meeting.runtime.sessionId : null,
  };
}
