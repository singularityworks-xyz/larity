import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { redisKeys } from "@larity/db/redis/keys";

const actors = new Map([
  ["host", { orgId: "org", role: "MEMBER" }],
  ["peer", { orgId: "org", role: "MEMBER" }],
  ["observer", { orgId: "org", role: "MEMBER" }],
  ["staff", { orgId: "org", role: "MEMBER" }],
  ["admin", { orgId: "org", role: "ADMIN" }],
  ["owner", { orgId: "org", role: "OWNER" }],
  ["stranger", { orgId: "elsewhere", role: "ADMIN" }],
]);
const roles = new Map([
  ["host", "HOST"],
  ["peer", "PARTICIPANT"],
  ["observer", "OBSERVER"],
]);
function meetingFor(actorId: string) {
  const role = roles.get(actorId);
  return {
    id: "meeting",
    client: { orgId: "org" },
    runtime: { sessionId: "session", state: "LIVE" },
    participants: role ? [{ userId: actorId, role }] : [],
  };
}
const invite = mock(async () => ({ id: "joined" }));
const change = mock(async () => ({ id: "participant" }));
const remove = mock(async () => ({ id: "participant" }));
const list = mock(async () => [{ id: "participant" }]);
const target = mock(async () => ({
  id: "participant",
  meetingId: "meeting",
  userId: "peer",
  role: "PARTICIPANT",
}));
const prisma = {
  meetingParticipant: {
    create: invite,
    findUnique: target,
    update: change,
    delete: remove,
    findMany: list,
  },
  user: {
    findUnique: mock(
      async ({ where }: { where: { id: string } }) =>
        actors.get(where.id) ?? null
    ),
  },
  meeting: {
    findUnique: mock(
      async ({
        select,
      }: {
        select: { participants: { where: { userId: string } } };
      }) => meetingFor(select.participants.where.userId)
    ),
  },
};
const redis = {
  eval: mock(async () => 1),
  srem: mock(async () => 1),
  publish: mock(async () => 1),
};
mock.module("@larity/db/client", () => ({ prisma }));
mock.module("@larity/db/redis", () => ({ redis }));
const { MeetingParticipantService: service } = await import(
  "./meeting-participant.service"
);
beforeEach(() => {
  for (const op of [
    invite,
    change,
    remove,
    list,
    redis.eval,
    redis.srem,
    redis.publish,
  ]) {
    op.mockClear();
  }
});
afterAll(() => mock.restore());

const internal = {
  meetingId: "meeting",
  userId: "staff",
  role: "PARTICIPANT" as const,
};

test("teammates, observers and admins from other organizations cannot change the audience", async () => {
  for (const actor of ["stranger", "staff", "observer", "peer", "unknown"]) {
    expect(await service.create(internal, actor)).toBeNull();
    expect(
      await service.update("participant", { role: "HOST" }, actor)
    ).toBeNull();
    expect(await service.remove("participant", actor)).toBeNull();
  }
  for (const op of [
    invite,
    change,
    remove,
    redis.eval,
    redis.srem,
    redis.publish,
  ]) {
    expect(op).not.toHaveBeenCalled();
  }
});
test("only members and same-organization managers can read the roster", async () => {
  for (const actor of ["unknown", "stranger", "staff"]) {
    expect(await service.findByMeeting("meeting", actor)).toBeNull();
  }
  expect(list).not.toHaveBeenCalled();
  for (const actor of ["host", "admin", "owner", "peer", "observer"]) {
    expect(await service.findByMeeting("meeting", actor)).toMatchObject([
      { id: "participant" },
    ]);
  }
});
test("hosts and admins can add same-organization teammates and external guests without email", async () => {
  for (const actor of ["host", "admin", "owner"]) {
    expect(await service.create(internal, actor)).toMatchObject({
      id: "joined",
    });
    expect(
      await service.create(
        { meetingId: "meeting", externalName: "Customer", role: "PARTICIPANT" },
        actor
      )
    ).toMatchObject({ id: "joined" });
  }
  expect(
    await service.create({ ...internal, userId: "stranger" }, "host")
  ).toBeNull();
  expect(
    await service.create({ ...internal, role: "HOST" }, "admin")
  ).toBeNull();
  expect(invite).toHaveBeenCalledTimes(6);
});
test("self-attendance does not confer role changes or access to another person's record", async () => {
  expect(await service.markAttended("participant", "peer")).toMatchObject({
    id: "participant",
  });
  expect(await service.markAttended("participant", "staff")).toBeNull();
  expect(
    await service.update("participant", { role: "HOST" }, "peer")
  ).toBeNull();
  expect(change).toHaveBeenCalledTimes(1);
});
test("removal writes a live-session block before deleting the participant and clears cached membership", async () => {
  await service.remove("participant", "host");
  expect(redis.eval).toHaveBeenCalledWith(
    expect.any(String),
    1,
    redisKeys.meetingSession("session"),
    "meeting",
    "removed:peer"
  );
  expect(redis.srem).toHaveBeenCalledWith(
    redisKeys.sessionParticipants("session"),
    "peer"
  );
  expect(remove).toHaveBeenCalledTimes(1);
  redis.eval.mockRejectedValueOnce(new Error("session unavailable"));
  await expect(service.remove("participant", "host")).rejects.toThrow(
    "session unavailable"
  );
  expect(remove).toHaveBeenCalledTimes(1);
});
test("demotion invalidates cached attendance and does not transfer the live host", async () => {
  expect(
    await service.update("participant", { role: "OBSERVER" }, "host")
  ).toMatchObject({ id: "participant" });
  expect(redis.srem).toHaveBeenCalledWith(
    redisKeys.sessionParticipants("session"),
    "peer"
  );
  target.mockResolvedValueOnce({
    id: "host-id",
    meetingId: "meeting",
    userId: "host",
    role: "HOST",
  });
  expect(await service.remove("host-id", "admin")).toBeNull();
  expect(remove).not.toHaveBeenCalled();
});

test("notify only after a successful live roster change, even if a notification subscriber is unavailable", async () => {
  remove.mockRejectedValueOnce({ code: "P2025" });
  await expect(service.remove("participant", "admin")).rejects.toMatchObject({
    code: "P2025",
  });
  expect(redis.publish).not.toHaveBeenCalled();
  expect(redis.srem).not.toHaveBeenCalled();
  redis.publish.mockRejectedValueOnce(new Error("notification failed"));
  expect(await service.remove("participant", "host")).toMatchObject({
    id: "participant",
  });
  expect(redis.publish).toHaveBeenCalledWith(
    "meeting.membership_changed.session",
    JSON.stringify({ sessionId: "session", userId: "peer" })
  );
  await service.update("participant", { role: "OBSERVER" }, "host");
  expect(redis.publish).toHaveBeenCalledTimes(2);
});
test("a missing or mismatched session hash cannot authorize deleting another session's cached attendance", async () => {
  redis.eval.mockResolvedValueOnce(0);
  await service.remove("participant", "admin");
  expect(redis.srem).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledWith({
    where: expect.objectContaining({
      meeting: expect.objectContaining({
        id: "meeting",
        runtime: { sessionId: "session", state: "LIVE" },
        client: {
          orgId: "org",
          org: { users: { some: { id: "admin", role: "ADMIN" } } },
        },
      }),
    }),
  });
});

test("a manager can assign a legacy schedule but cannot promote an observer to host", async () => {
  const scheduled = {
    ...meetingFor("admin"),
    runtime: { sessionId: "s", state: "CREATED" },
  };
  prisma.meeting.findUnique.mockResolvedValueOnce(scheduled);
  target.mockResolvedValueOnce({
    id: "participant",
    meetingId: "meeting",
    userId: "observer",
    role: "OBSERVER",
  });
  expect(
    await service.update("participant", { role: "HOST" }, "admin")
  ).toBeNull();
  expect(change).not.toHaveBeenCalled();
  prisma.meeting.findUnique.mockResolvedValueOnce(scheduled);
  expect(
    await service.create({ ...internal, role: "HOST" }, "admin")
  ).toMatchObject({ id: "joined" });
});
