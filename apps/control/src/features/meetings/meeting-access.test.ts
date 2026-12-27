import { afterAll, beforeEach, expect, mock, test } from "bun:test";

const id = "123e4567-e89b-12d3-a456-426614174000";
let actor = "host";
const getSession = mock(async () => ({
  session: { id: "auth" },
  user: { id: actor },
}));
const profile = {
  id,
  client: { orgId: "organization" },
  runtime: null,
  status: "SCHEDULED",
};
const create = mock(async () => ({ id }));
const list = mock(async () => []);
const change = mock(async () => ({ id }));
const drop = mock(async () => ({ id }));
const invite = mock(async () => ({ id }));
const find = mock(async () => ({
  ...profile,
  participants: actor === "host" ? [{ role: "HOST" }] : [],
}));
const prisma = {
  user: {
    findUnique: mock(async () => ({
      orgId: actor === "outside" ? "elsewhere" : "organization",
      role: actor === "outside" ? "ADMIN" : "MEMBER",
    })),
  },
  meeting: {
    findUnique: find,
    findMany: list,
    create,
    delete: drop,
    update: change,
  },
  meetingParticipant: {
    create: invite,
    findMany: list,
    delete: drop,
    update: change,
    findUnique: mock(async () => ({
      id,
      meetingId: id,
      userId: "peer",
      role: "PARTICIPANT",
    })),
  },
};
mock.module("../../lib/auth", () => ({ auth: { api: { getSession } } }));
mock.module("@larity/db/client", () => ({ prisma }));
mock.module("@larity/db/redis", () => ({ redis: {} }));
mock.module("@larity/jobs/meeting-handoffs", () => ({
  enqueueTranscriptionSummary: mock(),
  summaryJobId: mock(),
}));
mock.module("meeting-mode", () => ({
  AIBriefGeneratorService: {},
  BriefForbiddenError: Error,
  BriefNotFoundError: Error,
  reviewFindings: mock(),
}));
const { meetingsRoutes } = await import("./meetings.routes");

function request(method: string, path: string, body?: object) {
  return meetingsRoutes.handle(
    new Request(`http://localhost/meetings${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}
beforeEach(() => {
  actor = "host";
  for (const op of [create, list, drop, change, invite]) {
    op.mockClear();
  }
});
afterAll(() => mock.restore());
test("scheduling scopes the client and reserves the creator as host for desktop invitations", async () => {
  const response = await request("POST", "/", { clientId: id });
  expect(response.status).toBe(200);
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        client: { connect: { id, org: { users: { some: { id: "host" } } } } },
        participants: { create: { userId: "host", role: "HOST" } },
      }),
    })
  );
  expect(
    (await request("POST", `/${id}/participants`, { externalName: "Customer" }))
      .status
  ).toBe(200);
  expect(invite).toHaveBeenCalledTimes(1);
});
test("a roster read or mutation cannot bypass the actor check through the enclosing meeting", async () => {
  actor = "outside";
  const responses = await Promise.all([
    request("GET", `/${id}`),
    request("GET", `/${id}/participants`),
    request("POST", `/${id}/participants`, { externalName: "Guest" }),
    request("DELETE", `/participants/${id}`),
    request("PATCH", `/participants/${id}`, { role: "HOST" }),
    request("POST", `/participants/${id}/attended`),
    request("DELETE", `/${id}`),
    request("POST", `/${id}/start`),
  ]);
  expect(responses.map((r) => r.status)).toEqual(
    new Array(responses.length).fill(404)
  );
  for (const op of [invite, list, change, drop]) {
    expect(op).not.toHaveBeenCalled();
  }
});
test("the organization meeting list never scans another tenant", async () => {
  expect((await request("GET", "/")).status).toBe(200);
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        client: { org: { users: { some: { id: "host" } } } },
      }),
    })
  );
});

test("the route owns meeting and participant identity even when a body supplies other IDs", async () => {
  const other = "123e4567-e89b-12d3-a456-426614174009";
  expect(
    (
      await request("POST", `/${id}/participants`, {
        externalName: "Guest",
        meetingId: other,
      })
    ).status
  ).toBe(200);
  expect(invite).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        meeting: { connect: expect.objectContaining({ id }) },
      }),
    })
  );
  expect(
    (
      await request("PATCH", `/participants/${id}`, {
        role: "OBSERVER",
        userId: other,
        meetingId: other,
      })
    ).status
  ).toBe(200);
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({
      data: { role: "OBSERVER" },
      where: expect.objectContaining({
        id,
        userId: "peer",
        meeting: expect.objectContaining({ id }),
      }),
    })
  );
});
test("a participant invitation always names a person or identifies a user", async () => {
  const response = await request("POST", `/${id}/participants`, {});
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(invite).not.toHaveBeenCalled();
});
