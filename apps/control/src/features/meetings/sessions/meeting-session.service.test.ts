import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { redisKeys } from "@larity/db/redis/keys";

const operations: string[] = [];
const meetingRecord = {
  id: "meeting-1",
  clientId: "client-1",
  status: "SCHEDULED",
  runtime: null as { owner: string; sessionId: string; state: string } | null,
  participants: [{ userId: "host-1" }],
  title: "Planning",
  agenda: "Milestones",
  client: {
    id: "client-1",
    name: "Example",
    orgId: "org-1",
    org: { settings: {} },
  },
};

const prisma = {
  client: {
    findUnique: mock(async () => ({ id: "client-1", orgId: "org-1" })),
  },
  meeting: {
    create: mock(async () => ({ id: "meeting-2" })),
    deleteMany: mock(async () => ({ count: 1 })),
    findUnique: mock(async () => meetingRecord),
    update: mock(() => {
      operations.push("meeting.update");
      return Promise.resolve({});
    }),
  },
  meetingParticipant: {
    upsert: mock(async () => ({})),
  },
  user: {
    findUnique: mock(async () => ({ orgId: "org-1" })),
  },
};

const redis = {
  del: mock(() => {
    operations.push("redis.del");
    return Promise.resolve(1);
  }),
  expire: mock(async () => 1),
  get: mock(async () => null as string | null),
  hget: mock(async () => "true" as string | null),
  hgetall: mock(async () => ({}) as Record<string, string>),
  hset: mock((_key: string, ..._values: unknown[]) => {
    operations.push("redis.hset");
    return Promise.resolve(1);
  }),
  sadd: mock(async () => 1),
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
  return Promise.resolve({ generation: 1 });
});
const requestDrain = mock(() => {
  operations.push("drain");
  return Promise.resolve(true);
});
mock.module("@larity/db/meeting-runtime", () => ({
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
  prisma.meeting.findUnique.mockClear();
  prisma.meeting.update.mockClear();
  prisma.meetingParticipant.upsert.mockClear();
  prisma.user.findUnique.mockReset().mockResolvedValue({ orgId: "org-1" });
  redis.del.mockClear();
  redis.expire.mockClear();
  redis.get.mockClear();
  redis.hget.mockClear();
  redis.hgetall.mockClear();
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
    expect(
      new URL(result.websocketUrl).searchParams.get("ticket")
    ).toBeTruthy();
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
    expect(prisma.meeting.deleteMany).toHaveBeenCalledWith({
      where: { id: "meeting-2", status: "SCHEDULED", runtime: null },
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
      meetingId: "meeting-1",
      status: "active",
      userId: "host-1",
    });

    const result = await meetingSessionService.end(
      { sessionId: "session-1", reason: "user_ended" },
      "host-1"
    );

    expect(result).toEqual({ success: true, meetingId: "meeting-1" });
    expect(redis.hset).toHaveBeenCalledWith(
      redisKeys.meetingSession("session-1"),
      "status",
      "ending"
    );
    expect(requestDrain).toHaveBeenCalledWith("meeting-1", "session-1");
    expect(prisma.meeting.update).not.toHaveBeenCalled();
    expect(operations[0]).toBe("drain");
  });

  test("a teammate cannot impersonate the assigned host", async () => {
    await expect(
      meetingSessionService.start({ meetingId: "meeting-1" }, "peer")
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    redis.hgetall.mockResolvedValue({
      meetingId: "meeting-1",
      userId: "host-1",
      status: "active",
    });
    await expect(
      meetingSessionService.end({ sessionId: "s" }, "peer")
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
    expect(prisma.meetingParticipant.upsert).not.toHaveBeenCalled();
    expect(redis.sadd).not.toHaveBeenCalled();
  });
});
