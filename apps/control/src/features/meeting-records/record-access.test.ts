import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { Elysia } from "elysia";

const id = "123e4567-e89b-12d3-a456-426614174000";
const person = "actor";
const orgId = "org";
const client = { org: { users: { some: { id: person } } } };
const membership = { some: { userId: person } };
const writer = { some: { userId: person, role: { not: "OBSERVER" } } };
const visible = {
  client,
  OR: [{ meetingId: null }, { meeting: { client, participants: membership } }],
};
const editable = {
  client,
  OR: [{ meetingId: null }, { meeting: { client, participants: writer } }],
};
const rows = mock(async () => []);
const read = mock(async () => null);
const update = mock(async () => ({ id }));
const create = mock(async () => ({ id }));
const remove = mock(async () => ({ count: 1 }));
const next = mock(async () => null);
const recent = mock(async () => []);
const saved = {
  findMany: rows,
  findUnique: read,
  findFirst: read,
  create,
  update,
  delete: remove,
  deleteMany: remove,
};
const prisma = {
  meeting: { findFirst: next, findMany: recent, count: async () => 0 },
  decision: saved,
  importantPoint: saved,
  task: { ...saved, count: async () => 0 },
  openQuestion: saved,
};
const getSession = mock(async () => ({
  session: { id: "session" },
  user: { id: person, orgId, role: "ADMIN" },
}));
mock.module("../../lib/auth", () => ({ auth: { api: { getSession } } }));
mock.module("@larity/db/client", () => ({ prisma }));
const { homeRoutes } = await import("../home/home.routes");
const { tasksRoutes } = await import("./tasks/tasks.routes");
const { decisionsRoutes } = await import("./decisions/decisions.routes");
const { importantPointsRoutes } = await import(
  "./important-points/important-points.routes"
);
const { openQuestionsRoutes } = await import(
  "./open-questions/open-questions.routes"
);
const { requireAuth } = await import("../../middleware/auth");
const app = new Elysia().group("/api", (group) =>
  group
    .use(requireAuth)
    .use(homeRoutes)
    .use(tasksRoutes)
    .use(decisionsRoutes)
    .use(importantPointsRoutes)
    .use(openQuestionsRoutes)
);
function request(path: string, method = "GET", body?: object) {
  return app.handle(
    new Request(`http://localhost/api${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}
beforeEach(() => {
  for (const op of [rows, read, create, update, remove, next, recent]) {
    op.mockClear();
  }
});
afterAll(() => mock.restore());
test("home limits saved meeting context and commitments to members while retaining same-org live discovery", async () => {
  const response = await request("/home/");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const scope = { client: { ...client, orgId }, participants: membership };
  expect(next).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ ...scope, status: "SCHEDULED" }),
    })
  );
  expect(recent).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ ...scope, status: "ENDED" }),
    })
  );
  expect(recent).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        client: scope.client,
        OR: [
          { status: "LIVE" },
          { status: "SCHEDULED", participants: membership },
        ],
      }),
    })
  );
  expect(rows).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ ...visible, speakerId: person }),
    })
  );
});
test("decision history, tasks, questions and transcript evidence require membership even for administrators", async () => {
  for (const path of [
    "decisions",
    "tasks",
    "open-questions",
    "important-points",
  ]) {
    rows.mockClear();
    const response = await request(`/${path}/?meetingId=${id}`);
    expect(response.status).toBe(200);
    expect(rows).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ ...visible, meetingId: id }),
      })
    );
    read.mockClear();
    expect((await request(`/${path}/${id}`)).status).toBe(404);
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ ...visible, id }),
      })
    );
  }
  rows.mockClear();
  await request(`/decisions/ref/${id}/history`);
  expect(rows).toHaveBeenCalledWith(
    expect.objectContaining({ where: { decisionRef: id, ...visible } })
  );
});
test("an observer cannot write, resolve or delete a meeting-linked record", async () => {
  for (const path of [
    "decisions",
    "tasks",
    "open-questions",
    "important-points",
  ]) {
    remove.mockClear();
    await request(`/${path}/${id}`, "DELETE");
    expect(remove).toHaveBeenCalledWith({
      where: expect.objectContaining({ ...editable, id }),
    });
  }
  await request(`/open-questions/${id}/resolve`, "POST", { decisionId: id });
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ ...editable, id }),
      data: expect.objectContaining({
        resolvedByDecision: {
          connect: {
            ...visible,
            id,
            client: { ...client, openQuestions: { some: { id } } },
          },
        },
      }),
    })
  );
  await request(`/tasks/${id}/complete`, "POST");
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ ...editable, id }),
    })
  );
});
test("new records check the client, meeting, assignee, speaker and linked decision during insertion", async () => {
  const bound = { clientId: id, meetingId: id };
  for (const [path, body] of [
    ["decisions", { ...bound, title: "Decision", content: "content" }],
    ["open-questions", { ...bound, assigneeId: id, question: "Who?" }],
    ["tasks", { ...bound, title: "Task", assigneeId: id, decisionId: id }],
    ["important-points", { ...bound, content: "Evidence", speakerId: id }],
  ] as const) {
    create.mockClear();
    expect((await request(`/${path}/`, "POST", body)).status).toBe(200);
    const fields: Record<string, unknown> = {
      client: { connect: { ...client, id } },
      meeting: {
        connect: expect.objectContaining({
          id,
          clientId: id,
          participants: writer,
        }),
      },
    };
    if ("assigneeId" in body) {
      fields.assignee = { connect: { id, ...client } };
    }
    if ("speakerId" in body) {
      fields.speaker = { connect: { id, ...client } };
    }
    if ("decisionId" in body) {
      fields.decision = { connect: { id, ...visible, clientId: id } };
    }
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining(fields) })
    );
  }
});
test("a missing or unauthorized related record returns a controlled rejection", async () => {
  create.mockRejectedValueOnce({ code: "P2025" });
  expect(
    (
      await request("/important-points/", "POST", {
        clientId: id,
        meetingId: id,
        content: "Text",
      })
    ).status
  ).toBe(400);
});

test("status transitions and direct decision revision reads do not bypass record checks", async () => {
  for (const action of ["complete", "reopen", "block", "start"]) {
    read.mockClear();
    expect((await request(`/tasks/${id}/${action}`, "POST")).status).toBe(404);
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ ...editable, id }),
      })
    );
  }
  for (const path of [
    `/decisions/ref/${id}`,
    `/decisions/ref/${id}/version/1`,
  ]) {
    read.mockClear();
    expect((await request(path)).status).toBe(404);
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining(visible) })
    );
  }
  expect((await request(`/decisions/ref/${id}`, "DELETE")).status).toBe(200);
  expect(remove).toHaveBeenCalledWith({
    where: { ...editable, decisionRef: id },
  });
});
test("client-only records stay available, including removal of previous assignees and links", async () => {
  expect(
    (await request("/tasks/", "POST", { clientId: id, title: "Follow up" }))
      .status
  ).toBe(200);
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        client: { connect: { ...client, id } },
        meeting: undefined,
      }),
    })
  );
  expect(
    (
      await request(`/tasks/${id}`, "PATCH", {
        assigneeId: null,
        decisionId: null,
      })
    ).status
  ).toBe(200);
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ ...editable, id }),
      data: { assignee: { disconnect: true }, decision: { disconnect: true } },
    })
  );
});
