import { afterAll, beforeEach, expect, mock, test } from "bun:test";

const id = "123e4567-e89b-12d3-a456-426614174000";
let actor = "host";
const getSession = mock(async () => ({
  session: { id: "auth" },
  user: { id: actor },
}));
const profile = {
  id,
  clientId: "client",
  client: { orgId: "organization" },
  runtime: null,
  status: "SCHEDULED",
};
const create = mock(async () => ({ id }));
const list = mock(async () => []);
const change = mock(async () => ({ id }));
const drop = mock(async () => ({ id }));
const invite = mock(async () => ({ id }));
const transcript = mock(async () => ({ id, content: "context" }));
const existing = new Map([
  ["host", "HOST"],
  ["peer", "PARTICIPANT"],
  ["observer", "OBSERVER"],
]);
const find = mock(async () => ({
  ...profile,
  participants: existing.has(actor) ? [{ role: existing.get(actor) }] : [],
}));
const transaction = {
  task: { create },
  decision: { create },
  openQuestion: { create },
  importantPoint: { create },
  meeting: { update: change },
};
const prisma = {
  $queryRaw: mock(async () => []),
  decision: { findMany: list },
  task: { findMany: list },
  openQuestion: { findMany: list },
  importantPoint: { findMany: list },
  $transaction: async <T>(fn: (tx: typeof transaction) => Promise<T>) =>
    fn(transaction),
  user: {
    findUnique: mock(async () => ({
      orgId: actor === "outside" ? "elsewhere" : "organization",
      role: actor === "outside" || actor === "admin" ? "ADMIN" : "MEMBER",
    })),
  },
  transcript: { findUnique: transcript, create, update: change, delete: drop },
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
// Load the real meeting exports before replacing their database adapters.
// Mocking the barrel can replace the shared review function in other suites.
await import("meeting-mode");
mock.module("../../lib/auth", () => ({ auth: { api: { getSession } } }));
mock.module("@larity/db/client", () => ({ prisma }));
mock.module("@larity/db/redis", () => ({ redis: {} }));
mock.module("@larity/jobs/meeting-handoffs", () => ({
  enqueueTranscriptionSummary: mock(),
  summaryJobId: mock(),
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
  for (const op of [create, list, drop, change, invite, transcript]) {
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
    request("POST", `/${id}/cancel`),
    request("POST", `/${id}/end`),
    request("PATCH", `/${id}`, { title: "draft" }),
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

test("transcript and review reads require current membership even for an organization administrator", async () => {
  for (const user of ["removed", "outside", "admin"]) {
    actor = user;
    for (const suffix of [
      "/transcript",
      "/processing-status",
      "/insights",
      "",
    ]) {
      expect((await request("GET", `/${id}${suffix}`)).status).toBe(404);
    }
  }
  expect(transcript).not.toHaveBeenCalled();
  for (const user of ["peer", "observer", "host"]) {
    actor = user;
    const result = await request("GET", `/${id}/transcript`);
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toContain("no-store");
  }
  expect(transcript).toHaveBeenCalledTimes(3);
});
test("a participant cannot change a transcript, extract reviews or write a replacement summary", async () => {
  actor = "peer";
  for (const method of ["POST", "PATCH", "DELETE"]) {
    expect(
      (
        await request(
          method,
          `/${id}/transcript`,
          method === "DELETE" ? undefined : { content: "draft" }
        )
      ).status
    ).toBe(404);
  }
  expect(
    (await request("POST", `/${id}/extract`, { summary: "text" })).status
  ).toBe(404);
  expect((await request("PATCH", `/${id}`, { summary: "text" })).status).toBe(
    404
  );
  for (const action of [change, create, drop]) {
    expect(action).not.toHaveBeenCalled();
  }
});
test("submitted IDs cannot change the meeting or client behind an organizer's edit", async () => {
  const other = "123e4567-e89b-12d3-a456-426614174009";
  expect(
    (
      await request("PATCH", `/${id}/transcript`, {
        content: "transcript",
        meetingId: other,
      })
    ).status
  ).toBe(200);
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({
      data: { content: "transcript" },
      where: expect.objectContaining({ meetingId: id }),
    })
  );
  change.mockClear();
  expect(
    (await request("PATCH", `/${id}`, { title: "title", clientId: other }))
      .status
  ).toBe(200);
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({
      data: { title: "title" },
      where: expect.objectContaining({ id }),
    })
  );
});
test("meeting lists use metadata only", async () => {
  await request("GET", "/");
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({
      omit: { summary: true, speakerMappings: true, preMeetingBrief: true },
    })
  );
});

test("a host can create and remove the assigned transcript while an uninvited administrator can only edit metadata", async () => {
  const other = "123e4567-e89b-12d3-a456-426614174009";
  expect(
    (
      await request("POST", `/${id}/transcript`, {
        meetingId: other,
        content: "draft",
      })
    ).status
  ).toBe(200);
  const scope = expect.objectContaining({
    id,
    participants: { some: { userId: "host", role: "HOST" } },
  });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: { meeting: { connect: scope }, content: "draft", format: "RAW" },
    })
  );
  expect((await request("DELETE", `/${id}/transcript`)).status).toBe(200);
  expect(drop).toHaveBeenCalledWith({
    where: { meetingId: id, meeting: scope },
  });
  actor = "admin";
  expect((await request("PATCH", `/${id}`, { title: "next" })).status).toBe(
    200
  );
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({
      omit: { summary: true, preMeetingBrief: true, speakerMappings: true },
    })
  );
  expect(
    (await request("PATCH", `/${id}`, { summary: "private" })).status
  ).toBe(404);
  expect((await request("DELETE", `/${id}/transcript`)).status).toBe(404);
  expect(drop).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenCalledTimes(1);
});
test("extraction binds every meeting, client and assigned user to the organizer's organization", async () => {
  const other = "123e4567-e89b-12d3-a456-426614174009";
  const response = await request("POST", `/${id}/extract`, {
    meetingId: other,
    clientId: other,
    tasks: [{ title: "Task", assigneeId: other }],
    importantPoints: [{ content: "Point", speakerId: other }],
  });
  expect(response.status).toBe(200);
  const orgId = "organization";
  const links = {
    client: { connect: { id: "client", orgId } },
    meeting: {
      connect: expect.objectContaining({
        id,
        clientId: "client",
        participants: { some: { userId: "host", role: "HOST" } },
      }),
    },
  };
  const user = { connect: { id: other, orgId } };
  expect(create).toHaveBeenCalledWith({
    data: expect.objectContaining({ ...links, assignee: user }),
  });
  expect(create).toHaveBeenCalledWith({
    data: expect.objectContaining({ ...links, speaker: user }),
  });
});

test("saved reviews do not reveal another meeting through the resolving decision or a related task", async () => {
  actor = "peer";
  expect((await request("GET", `/${id}/insights`)).status).toBe(200);
  const client = { org: { users: { some: { id: actor } } } };
  const visible = {
    client,
    OR: [
      { meetingId: null },
      { meeting: { client, participants: { some: { userId: actor } } } },
    ],
  };
  const resolution = {
    OR: [{ resolvedByDecisionId: null }, { resolvedByDecision: visible }],
  };
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        meetingId: id,
        ...visible,
        AND: expect.arrayContaining([resolution]),
      }),
    })
  );
  expect((await request("GET", `/${id}`)).status).toBe(200);
  expect(find).toHaveBeenCalledWith(
    expect.objectContaining({
      include: expect.objectContaining({
        tasks: expect.objectContaining({
          where: expect.objectContaining(visible),
        }),
        openQuestions: expect.objectContaining({
          where: expect.objectContaining(visible),
        }),
      }),
    })
  );
});
