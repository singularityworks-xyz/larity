import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { redisKeys } from "@larity/db/redis/keys";

const operations: string[] = [];
const meetingRecord = {
  id: "meeting-1",
  clientId: "client-1",
  status: "SCHEDULED",
  runtime: null as { owner: string; sessionId: string; state: string } | null,
  participants: [{ id: "m-host", userId: "host-1", role: "HOST" }],
  title: "Planning",
  agenda: "Milestones",
  client: {
    id: "client-1",
    name: "Example",
    orgId: "org-1",
    org: { settings: {} },
  },
};

const membership = {
  create: mock(async () => ({ role: "PARTICIPANT" })),
  update: mock(async () => ({})),
};
const cleanup = {
  $queryRaw: mock(async () => [{ id: "meeting-2" }]),
  meeting: { deleteMany: mock(async () => ({ count: 1 })) },
};
const live = {
  sessionId: "session-1",
  meetingId: "meeting-1",
  state: "LIVE",
  meeting: {
    client: { orgId: "org-1" },
    participants: [
      { userId: "host-1", role: "HOST", user: { orgId: "org-1" } },
      { userId: "peer", role: "PARTICIPANT", user: { orgId: "org-1" } },
      { userId: "spectator", role: "OBSERVER", user: { orgId: "org-1" } },
    ],
  },
};
const prisma = {
  meetingRuntime: { findUnique: mock(async () => live as typeof live | null) },
  $transaction: async <T>(
    fn: (
      tx: typeof cleanup & { meetingParticipant: typeof membership }
    ) => Promise<T>
  ) => {
    try {
      const result = await fn({ ...cleanup, meetingParticipant: membership });
      operations.push("commit");
      return result;
    } catch (error) {
      operations.push("rollback");
      throw error;
    }
  },
  client: {
    findUnique: mock(async () => ({ id: "client-1", orgId: "org-1" })),
  },
  meeting: {
    findMany: mock(async () => [
      {
        ...meetingRecord,
        runtime: { sessionId: "session-1" },
        participants: [{ userId: "host-1", user: { name: "Host" } }],
      },
    ]),
    create: mock(async () => ({ id: "meeting-2" })),
    deleteMany: mock(async () => ({ count: 1 })),
    findUnique: mock(async () => meetingRecord),
    update: mock(() => {
      operations.push("meeting.update");
      return Promise.resolve({});
    }),
  },
  meetingParticipant: membership,
  user: {
    findUnique: mock(async () => ({ orgId: "org-1" })),
  },
};

const redis = {
  eval: mock(async () => 1),
  del: mock(() => {
    operations.push("redis.del");
    return Promise.resolve(1);
  }),
  expire: mock(async () => 1),
  get: mock(async () => null as string | null),
  hmget: mock(async () => ["meeting-1", null] as (string | null)[]),
  hget: mock(async () => "true" as string | null),
  hgetall: mock(async () => ({}) as Record<string, string>),
  hset: mock((_key: string, ..._values: unknown[]) => {
    operations.push("redis.hset");
    return Promise.resolve(1);
  }),
  sadd: mock(async () => 1),
  scard: mock(async () => 1),
  set: mock(async () => "OK" as string | null),
};

const preloadContext = mock(() => {
  operations.push("context.preload");
  return Promise.resolve();
});
class MeetingCapacityError extends Error {}
const checkAdmission = mock(async () => undefined);
const reserveMeeting = mock(() => {
  operations.push("claim");
  return Promise.resolve({ generation: 1 } as { generation: number } | null);
});
const requestDrain = mock(() => {
  operations.push("drain");
  return Promise.resolve(true);
});
mock.module("@larity/db/meeting-runtime", () => ({
  importTranscriptRuntime: mock(),
  reserveMeeting,
  checkAdmission,
  MeetingCapacityError,
  requestDrain,
}));
mock.module("@larity/db/client", () => ({ prisma }));
mock.module("@larity/db/redis", () => ({ redis }));
mock.module("./session-context", () => ({ preloadContext }));

const { meetingSessionService } = await import("./meeting-session.service");

beforeEach(() => {
  operations.length = 0;
  prisma.client.findUnique.mockClear();
  prisma.meeting.create.mockClear();
  prisma.meeting.findUnique.mockReset().mockResolvedValue(meetingRecord);
  prisma.meeting.update.mockClear();
  prisma.meetingParticipant.create.mockClear();
  prisma.meetingParticipant.update.mockClear();
  prisma.user.findUnique.mockReset().mockResolvedValue({ orgId: "org-1" });
  prisma.meetingRuntime.findUnique.mockReset().mockResolvedValue(live);
  redis.eval.mockReset().mockResolvedValue(1);
  reserveMeeting.mockClear();
  requestDrain.mockClear();
  redis.del.mockClear();
  redis.expire.mockClear();
  redis.get.mockClear();
  redis.hget.mockReset().mockResolvedValue("true");
  redis.hgetall.mockReset().mockResolvedValue({});
  redis.hset.mockClear();
  redis.sadd.mockClear();
  redis.set.mockClear();
  preloadContext.mockClear();
});

afterAll(() => mock.restore());

describe("meeting session side effects", () => {
  test("rejects closed admission before preloading or advertising", async () => {
    checkAdmission.mockRejectedValueOnce(new MeetingCapacityError());
    await expect(
      meetingSessionService.start({ meetingId: "meeting-1" }, "host-1")
    ).rejects.toMatchObject({ code: "CAPACITY_UNAVAILABLE" });
    expect(operations).toEqual([]);
  });
  test("prepares private state before reserving the meeting and advertising the winner", async () => {
    const result = await meetingSessionService.start(
      { meetingId: "meeting-1" },
      "host-1"
    );
    const sessionKey = redisKeys.meetingSession(result.sessionId);
    const sessionWrite = redis.hset.mock.calls.find(
      ([key]) => key === sessionKey
    );

    expect(result).toMatchObject({
      meetingId: "meeting-1",
      status: "initializing",
      allowNameCustomization: true,
    });
    expect(sessionWrite?.[1]).toMatchObject({
      userId: "host-1",
      status: "initializing",
      meetingId: "meeting-1",
    });
    expect(reserveMeeting).toHaveBeenCalledWith(
      { meetingId: "meeting-1", orgId: "org-1" },
      "host-1",
      result.sessionId
    );
    const ticket = new URL(result.websocketUrl).searchParams.get("ticket");
    expect(ticket).toBeTruthy();
    expect(redis.set).toHaveBeenCalledWith(
      redisKeys.socketTicket(ticket ?? ""),
      JSON.stringify({
        sessionId: result.sessionId,
        userId: "host-1",
        role: "host",
      }),
      "EX",
      14_400
    );
    expect(operations.indexOf("redis.hset")).toBeLessThan(
      operations.indexOf("claim")
    );
    expect(redis.sadd).toHaveBeenCalledWith(
      redisKeys.activeSessions(),
      result.sessionId
    );
  });

  test("losing the last slot removes only an unclaimed ad hoc meeting", async () => {
    prisma.meeting.findUnique.mockResolvedValueOnce({
      ...meetingRecord,
      id: "meeting-2",
    });
    reserveMeeting.mockRejectedValueOnce(new MeetingCapacityError());
    await expect(
      meetingSessionService.startAdhoc({ clientId: "client-1" }, "host-1")
    ).rejects.toMatchObject({ code: "CAPACITY_UNAVAILABLE" });
    expect(cleanup.$queryRaw).toHaveBeenCalledTimes(1);
    expect(cleanup.meeting.deleteMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: "meeting-2",
        runtime: null,
        transcript: null,
        importantPoints: { none: {} },
        AND: [
          expect.objectContaining({ id: "meeting-2", status: "SCHEDULED" }),
        ],
      }),
    });
    expect(redis.del).toHaveBeenCalledTimes(1);
  });

  test("the reserving host can repair publication without a second reservation", async () => {
    prisma.meeting.findUnique.mockResolvedValueOnce({
      ...meetingRecord,
      status: "LIVE",
      runtime: { owner: "awaiting-host", sessionId: "reserved", state: "LIVE" },
    });
    redis.hgetall.mockResolvedValueOnce({
      meetingId: "meeting-1",
      userId: "host-1",
      startedAt: "42",
      sessionId: "reserved",
      status: "initializing",
    });
    const result = await meetingSessionService.start(
      { meetingId: "meeting-1" },
      "host-1"
    );
    expect(result.sessionId).toBe("reserved");
    expect(result.createdAt).toBe(42);
    expect(operations).not.toContain("claim");
    expect(redis.sadd).toHaveBeenCalledWith(
      redisKeys.activeSessions(),
      "reserved"
    );
  });

  test("requests durable drain without racing the owner to mark the meeting ended", async () => {
    redis.hgetall.mockResolvedValue({
      sessionId: "session-1",
      meetingId: "meeting-1",
      status: "active",
      userId: "host-1",
    });

    const result = await meetingSessionService.end(
      { sessionId: "session-1", reason: "user_ended" },
      "host-1"
    );

    expect(result).toEqual({ success: true, meetingId: "meeting-1" });
    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      redisKeys.meetingSession("session-1"),
      "session-1",
      "meeting-1",
      "host-1",
      expect.any(String),
      "user_ended"
    );
    expect(requestDrain).toHaveBeenCalledWith(
      "meeting-1",
      "session-1",
      "host-1"
    );
    expect(prisma.meeting.update).not.toHaveBeenCalled();
    expect(operations[0]).toBe("drain");
  });

  test("a teammate cannot impersonate the assigned host", async () => {
    await expect(
      meetingSessionService.start({ meetingId: "meeting-1" }, "peer")
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    redis.hgetall.mockResolvedValue({
      sessionId: "session-1",
      meetingId: "meeting-1",
      userId: "host-1",
      status: "active",
    });
    await expect(
      meetingSessionService.end({ sessionId: "session-1" }, "peer")
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(operations).toEqual([]);
  });

  test("rejects an ad-hoc meeting for a client in another organization", async () => {
    prisma.client.findUnique.mockResolvedValue({
      id: "client-2",
      orgId: "org-2",
    });

    await expect(
      meetingSessionService.startAdhoc({ clientId: "client-2" }, "user-1")
    ).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(prisma.meeting.create).not.toHaveBeenCalled();
  });

  test("rejects a participant from another organization before recording membership", async () => {
    redis.hgetall.mockResolvedValue({
      sessionId: "session-1",
      meetingId: "meeting-1",
      status: "active",
      userId: "host-1",
    });
    prisma.meeting.findUnique.mockResolvedValue({
      ...meetingRecord,
      client: { ...meetingRecord.client, orgId: "org-1" },
    });
    prisma.user.findUnique.mockResolvedValue({ orgId: "org-2" });

    await expect(
      meetingSessionService.join("session-1", "user-2")
    ).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(prisma.meetingParticipant.create).not.toHaveBeenCalled();
    expect(redis.sadd).not.toHaveBeenCalled();
  });
});

function sessionJoin(userId: string, role?: string) {
  redis.hgetall.mockResolvedValue({
    sessionId: "s",
    meetingId: "meeting-1",
    status: "active",
    userId: "host-1",
  });
  prisma.meeting.findUnique.mockResolvedValue({
    ...meetingRecord,
    status: "LIVE",
    runtime: { owner: "worker-1", sessionId: "s", state: "LIVE" },
    participants: role ? [{ id: "membership", userId, role }] : [],
  });
  return meetingSessionService.join("s", userId);
}

test("joining does not promote a meeting observer or recreate a removed host", async () => {
  for (const [userId, role] of [
    ["peer", "OBSERVER"],
    ["host-1", "PARTICIPANT"],
    ["host-1", undefined],
  ] as const) {
    await expect(sessionJoin(userId, role)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  }
  expect(prisma.meetingParticipant.create).not.toHaveBeenCalled();
  expect(redis.sadd).not.toHaveBeenCalled();
  expect(redis.set).not.toHaveBeenCalled();
});
test("revocation blocks autojoin until a manager explicitly invites the teammate again", async () => {
  redis.hget.mockImplementation(async (_key?: string, field?: string) =>
    field === "removed:peer" ? "1" : "true"
  );
  await expect(sessionJoin("peer")).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  expect(redis.set).not.toHaveBeenCalled();
  expect(prisma.meetingParticipant.create).not.toHaveBeenCalled();
  expect((await sessionJoin("peer", "PARTICIPANT")).role).toBe("participant");
  expect(prisma.meetingParticipant.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        id: "membership",
        role: "PARTICIPANT",
        userId: "peer",
      }),
      data: { attendedAt: expect.any(Date) },
    })
  );
});
test("new teammates, current participants and the current host can join without changing roles", async () => {
  expect((await sessionJoin("new")).role).toBe("participant");
  expect((await sessionJoin("peer", "PARTICIPANT")).role).toBe("participant");
  expect((await sessionJoin("host-1", "HOST")).role).toBe("host");
  expect(prisma.meetingParticipant.create).toHaveBeenCalledTimes(1);
  expect(prisma.meetingParticipant.update).toHaveBeenCalledTimes(2);
  expect(redis.set).toHaveBeenCalledTimes(3);
});

test("a removal, expiration or changed session racing the first join rolls back before a ticket is issued", async () => {
  for (const data of [
    ["meeting-1", "1"],
    [null, null],
    ["other", null],
  ]) {
    redis.hmget.mockResolvedValueOnce(data);
    await expect(sessionJoin("new")).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  }
  expect(operations).toEqual(["rollback", "rollback", "rollback"]);
  expect(redis.sadd).not.toHaveBeenCalled();
  expect(redis.set).not.toHaveBeenCalled();
});
test("two first joins racing may confirm an existing active participant, never create an override", async () => {
  membership.create.mockRejectedValueOnce({ code: "P2002" });
  expect((await sessionJoin("new")).role).toBe("participant");
  expect(membership.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        meetingId_userId: { meetingId: "meeting-1", userId: "new" },
        role: "PARTICIPANT",
        meeting: {
          client: { orgId: "org-1" },
          runtime: { sessionId: "s", state: "LIVE" },
        },
        user: { orgId: "org-1" },
      }),
      data: { attendedAt: expect.any(Date) },
    })
  );
  membership.create.mockRejectedValueOnce({ code: "P2002" });
  membership.update.mockRejectedValueOnce({ code: "P2025" });
  await expect(sessionJoin("other")).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  expect(redis.set).toHaveBeenCalledTimes(1);
});

const cached = {
  sessionId: "session-1",
  meetingId: "meeting-1",
  userId: "host-1",
  status: "active",
  startedAt: "1000",
};
test("an unowned meeting must be explicitly assigned a host before the start path runs", async () => {
  prisma.meeting.findUnique.mockResolvedValueOnce({
    ...meetingRecord,
    participants: [],
  });
  await expect(
    meetingSessionService.start({ meetingId: "meeting-1" }, "host-1")
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(preloadContext).not.toHaveBeenCalled();
  expect(reserveMeeting).not.toHaveBeenCalled();
});
test("a declined reservation discards only the prepared session, config and context", async () => {
  reserveMeeting.mockResolvedValueOnce(null);
  await expect(
    meetingSessionService.start({ meetingId: "meeting-1" }, "host-1")
  ).rejects.toMatchObject({ code: "SESSION_EXISTS" });
  const key = redis.hset.mock.calls[0]?.[0];
  const id = String(key).split(":").at(-1) ?? "";
  expect(redis.del).toHaveBeenCalledWith(
    key,
    redisKeys.sessionConfig(id),
    redisKeys.meetingContext(id)
  );
  expect(redis.sadd).not.toHaveBeenCalled();
  expect(redis.set).not.toHaveBeenCalled();
});
test("the cached host cannot operate after removal, role loss, transfer or runtime reassignment", async () => {
  redis.hgetall.mockResolvedValue(cached);
  for (const runtime of [
    null,
    { ...live, sessionId: "other" },
    { ...live, meeting: { ...live.meeting, participants: [] } },
    ...[
      { role: "OBSERVER" },
      { role: "PARTICIPANT" },
      { role: "HOST", user: { orgId: "elsewhere" } },
    ].map((change) => ({
      ...live,
      meeting: {
        ...live.meeting,
        participants: [
          { userId: "host-1", user: { orgId: "org-1" }, ...change },
        ],
      },
    })),
  ]) {
    prisma.meetingRuntime.findUnique.mockResolvedValue(runtime);
    await expect(
      meetingSessionService.end({ sessionId: "session-1" }, "host-1")
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      meetingSessionService.updateConfig("session-1", "host-1", {
        allowNameCustomization: false,
      })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  }
  expect(requestDrain).not.toHaveBeenCalled();
  expect(redis.eval).not.toHaveBeenCalled();
  expect(redis.hset).not.toHaveBeenCalled();
});
test("a refused durable drain never edits cached state or reports success", async () => {
  redis.hgetall.mockResolvedValue(cached);
  requestDrain.mockResolvedValueOnce(false);
  await expect(
    meetingSessionService.end({ sessionId: "session-1" }, "host-1")
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(redis.hset).not.toHaveBeenCalled();
  expect(redis.eval).not.toHaveBeenCalled();
});
test("status is visible only to a current live viewer and bound to both IDs", async () => {
  redis.hgetall.mockResolvedValue(cached);
  for (const actor of ["host-1", "peer"]) {
    expect(
      await meetingSessionService.getStatus("session-1", actor)
    ).toMatchObject({ meetingId: "meeting-1" });
  }
  for (const actor of ["other", "spectator"]) {
    expect(
      await meetingSessionService.getStatus("session-1", actor)
    ).toBeNull();
  }
  redis.get.mockResolvedValueOnce("session-1");
  expect(
    await meetingSessionService.getByMeetingId("other-meeting", "peer")
  ).toBeNull();
  redis.hgetall.mockResolvedValueOnce({ ...cached, sessionId: "other" });
  expect(await meetingSessionService.getStatus("session-1", "peer")).toBeNull();
});

test("a live current host controls the matching config, refusing a replaced or expired hash", async () => {
  redis.hgetall.mockResolvedValue(cached);
  const config = { allowNameCustomization: false };
  await meetingSessionService.updateConfig("session-1", "host-1", config);
  expect(redis.eval).toHaveBeenCalledWith(
    expect.any(String),
    2,
    redisKeys.meetingSession("session-1"),
    redisKeys.sessionConfig("session-1"),
    "session-1",
    "meeting-1",
    "host-1",
    "false"
  );
  redis.eval.mockResolvedValueOnce(0);
  await expect(
    meetingSessionService.updateConfig("session-1", "host-1", config)
  ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
  redis.hgetall.mockResolvedValue({ ...cached, sessionId: "other" });
  await expect(
    meetingSessionService.updateConfig("session-1", "host-1", config)
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(redis.eval).toHaveBeenCalledTimes(2);
});
test("the authorized owner can retry ending but cannot change a draining session", async () => {
  redis.hgetall.mockResolvedValue({ ...cached, status: "ending" });
  prisma.meetingRuntime.findUnique.mockResolvedValue({
    ...live,
    state: "DRAINING",
  });
  expect(
    await meetingSessionService.end({ sessionId: "session-1" }, "host-1")
  ).toMatchObject({ success: true });
  await expect(
    meetingSessionService.updateConfig("session-1", "host-1", {
      allowNameCustomization: false,
    })
  ).rejects.toMatchObject({ code: "SESSION_ENDING" });
  expect(
    await meetingSessionService.isValidSession("session-1", "host-1", "host")
  ).toBe(false);
  expect(redis.eval).not.toHaveBeenCalled();
  expect(requestDrain).not.toHaveBeenCalled();
});
test("Redis host and participant roles must match current viewer rights", async () => {
  redis.hgetall.mockResolvedValue(cached);
  expect(
    await meetingSessionService.isValidSession("session-1", "host-1", "host")
  ).toBe(true);
  expect(
    await meetingSessionService.isValidSession(
      "session-1",
      "peer",
      "participant"
    )
  ).toBe(true);
  expect(
    await meetingSessionService.isValidSession(
      "session-1",
      "spectator",
      "participant"
    )
  ).toBe(false);
  expect(
    await meetingSessionService.isValidSession("session-1", "peer", "host")
  ).toBe(false);
  redis.hgetall.mockResolvedValue({ ...cached, userId: "peer" });
  expect(
    await meetingSessionService.isValidSession("session-1", "peer", "host")
  ).toBe(false);
});
test("organization discovery skips stale mappings, removed hosts and unrelated hashes", async () => {
  redis.get.mockResolvedValueOnce("other");
  expect(await meetingSessionService.getActiveForOrg("new")).toEqual([]);
  for (const row of [
    ["session-1", "meeting-2", "host-1", "active"],
    ["session-1", "meeting-1", "removed", "active"],
    ["session-1", "meeting-1", "host-1", "ending"],
  ]) {
    redis.get.mockResolvedValueOnce("session-1");
    redis.hmget.mockResolvedValueOnce(row);
    expect(await meetingSessionService.getActiveForOrg("new")).toEqual([]);
  }
  redis.get.mockResolvedValueOnce("session-1");
  redis.hmget.mockResolvedValueOnce([
    "session-1",
    "meeting-1",
    "host-1",
    "active",
  ]);
  expect(await meetingSessionService.getActiveForOrg("new")).toMatchObject([
    { sessionId: "session-1", hostUserId: "host-1" },
  ]);
});

test("failed publication or a lost database acknowledgement preserve the winning host's recovery state", async () => {
  reserveMeeting.mockRejectedValueOnce(new Error("unknown commit outcome"));
  await expect(
    meetingSessionService.start({ meetingId: "meeting-1" }, "host-1")
  ).rejects.toThrow("unknown commit outcome");
  expect(redis.del).not.toHaveBeenCalled();
  redis.set.mockRejectedValueOnce(new Error("failed publish"));
  await expect(
    meetingSessionService.start({ meetingId: "meeting-1" }, "host-1")
  ).rejects.toThrow("failed publish");
  expect(redis.del).not.toHaveBeenCalled();
});
test("a rejected context preload discards the prepared keys before attempting reservation", async () => {
  preloadContext.mockRejectedValueOnce(new Error("unavailable"));
  await expect(
    meetingSessionService.start({ meetingId: "meeting-1" }, "host-1")
  ).rejects.toMatchObject({ code: "CONTEXT_PRELOAD_FAILED" });
  expect(redis.del).toHaveBeenCalledTimes(1);
  expect(reserveMeeting).not.toHaveBeenCalled();
});
