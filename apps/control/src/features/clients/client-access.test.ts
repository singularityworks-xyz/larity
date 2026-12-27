import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { Elysia } from "elysia";

const id = "123e4567-e89b-12d3-a456-426614174000";
const orgId = "123e4567-e89b-12d3-a456-426614174001";
const outsider = "123e4567-e89b-12d3-a456-426614174002";
const actor = "team-member";
let storedRole = "MEMBER";
let loginRole = "MEMBER";
const create = mock(async () => ({ id }));
const change = mock(async () => ({ id }));
const drop = mock(async () => ({ id }));
const read = mock(async () => ({ id }));
const list = mock(async () => []);
const seed = mock(async () => ({ count: 1 }));
const table = {
  create,
  update: change,
  delete: drop,
  findUnique: read,
  findMany: list,
};
const user = mock(
  async () =>
    ({ id: actor, orgId, role: storedRole }) as {
      id: string;
      orgId: string;
      role: string;
    } | null
);
const tx = {
  $executeRaw: mock(async () => 1),
  user: { findUnique: user },
  policyGuardrail: { createMany: seed, count: mock(async () => 0) },
};
const prisma = {
  user: { findUnique: user },
  client: table,
  clientMember: table,
  policyGuardrail: table,
  $transaction: <T>(fn: (db: typeof tx) => Promise<T>) => fn(tx),
};
const getSession = mock(async () => ({
  session: { id: "session" },
  user: { id: actor, orgId, role: loginRole },
}));
mock.module("../../lib/auth", () => ({ auth: { api: { getSession } } }));
mock.module("@larity/db/client", () => ({ prisma }));
const { requireAuth } = await import("../../middleware/auth");
const { clientsRoutes } = await import("./clients.routes");
const { policyGuardrailsRoutes } = await import(
  "./guardrails/policy-guardrails.routes"
);
const app = new Elysia().group("/api", (g) =>
  g.use(requireAuth).use(clientsRoutes).use(policyGuardrailsRoutes)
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
  storedRole = "MEMBER";
  loginRole = "MEMBER";
  for (const op of [create, change, drop, read, list, seed, user]) {
    op.mockClear();
  }
});
afterAll(() => mock.restore());
test("member access to speaker contact directory", async () => {
  const response = await request(`/clients/${id}/members`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { clientId: id, client: clientScope("MEMBER") },
      select: { id: true, name: true, image: true, role: true },
    })
  );
});
test("members cannot change client or speaker records, even with stale admin permissions", async () => {
  loginRole = "ADMIN";
  for (const [route, method, body] of [
    [`/clients/${id}/members`, "POST", { name: "External" }],
    [`/clients/members/${id}`, "PATCH", { name: "External" }],
    [`/clients/members/${id}`, "DELETE"],
    [`/clients/${id}`, "PATCH", { name: "External" }],
    [`/clients/${id}`, "DELETE"],
  ] as const) {
    expect((await request(route, method, body)).status).toBe(403);
  }
  for (const fn of [create, drop, change]) {
    expect(fn).not.toHaveBeenCalled();
  }
});

function clientScope(role: string) {
  return { orgId, org: { users: { some: { id: actor, role } } } };
}
test("manager edits preserve the owning organization and client", async () => {
  storedRole = "ADMIN";
  loginRole = "ADMIN";
  const client = clientScope("ADMIN");
  await request(`/clients/${id}`);
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id, ...client } })
  );
  expect(
    (
      await request(`/clients/${id}/members`, "POST", {
        name: "Guest",
        clientId: outsider,
      })
    ).status
  ).toBe(200);
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ client: { connect: { id, ...client } } }),
    })
  );
  await request(`/clients/members/${id}`, "PATCH", {
    name: "Changed",
    clientId: outsider,
  });
  await request(`/clients/members/${id}`, "DELETE");
  expect(change).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id, client },
      data: { name: "Changed" },
    })
  );
  expect(drop).toHaveBeenCalledWith({ where: { id, client } });
  await request(`/clients/${id}`, "DELETE");
  expect(drop).toHaveBeenCalledWith({ where: { id, ...client } });
});
const custom = {
  orgId,
  name: "Example",
  description: "Org preference",
  ruleType: "CUSTOM",
};
test("settings read built-in and user policies within the same organization and guard active client selection", async () => {
  const member = clientScope("MEMBER");
  const response = await request(`/policy-guardrails/?orgId=${orgId}`);
  expect(response.status).toBe(200);
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        ...member,
        AND: expect.arrayContaining([
          { OR: [{ clientId: null }, { client: { orgId } }] },
        ]),
      }),
    })
  );
  list.mockClear();
  await request(`/policy-guardrails/active?orgId=${orgId}&clientId=${id}`);
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        orgId,
        org: { ...member.org, clients: { some: { id } } },
        isActive: true,
        OR: [{ clientId: null }, { clientId: id }],
      }),
    })
  );
  expect((await request(`/policy-guardrails/?orgId=${outsider}`)).status).toBe(
    403
  );
});
test("members can customize rules but cannot forge a creator, client, or organization", async () => {
  const member = clientScope("MEMBER");
  expect(
    (
      await request("/policy-guardrails/", "POST", {
        ...custom,
        orgId: outsider,
      })
    ).status
  ).toBe(403);
  expect(create).not.toHaveBeenCalled();
  expect(
    (
      await request("/policy-guardrails/", "POST", {
        ...custom,
        clientId: id,
        createdById: outsider,
      })
    ).status
  ).toBe(200);
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        org: { connect: { id: orgId, ...member.org } },
        client: { connect: { id, orgId } },
        createdBy: { connect: { id: actor, orgId } },
      }),
    })
  );
  for (const [suffix, method, body] of [
    ["", "PATCH", { isActive: true, orgId: outsider }],
    ["/activate", "POST"],
    ["/deactivate", "POST"],
  ] as const) {
    change.mockClear();
    expect(
      (await request(`/policy-guardrails/${id}${suffix}`, method, body)).status
    ).toBe(200);
    expect(change).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id, ...member }),
      })
    );
  }
  await request(`/policy-guardrails/${id}`, "DELETE");
  expect(drop).toHaveBeenCalledWith({
    where: expect.objectContaining({ id, ...member }),
  });
});
test("only current organization members can seed default policies", async () => {
  expect(
    (await request("/policy-guardrails/seed", "POST", { orgId: outsider }))
      .status
  ).toBe(403);
  expect(seed).not.toHaveBeenCalled();
  expect(
    (await request("/policy-guardrails/seed", "POST", { orgId })).status
  ).toBe(200);
  expect(user).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: actor, orgId } })
  );
  expect(seed).toHaveBeenCalledTimes(1);
});

test("fresh ownership permits full contact details and scoped client creation", async () => {
  storedRole = "OWNER";
  const client = clientScope("OWNER");
  expect((await request(`/clients/${id}/members`)).status).toBe(200);
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { clientId: id, client },
      select: undefined,
    })
  );
  expect(
    (
      await request("/clients/", "POST", {
        name: "Example",
        slug: "example",
        orgId: outsider,
      })
    ).status
  ).toBe(200);
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: {
        name: "Example",
        slug: "example",
        org: { connect: { id: orgId, ...client.org } },
      },
    })
  );
});
test("a removed user cannot use stale directory or guardrail authority", async () => {
  for (const path of [
    "/clients/",
    `/clients/${id}/members`,
    "/policy-guardrails/",
  ]) {
    user.mockResolvedValueOnce(null);
    expect((await request(path)).status).toBe(403);
  }
  expect(list).not.toHaveBeenCalled();
  user
    .mockResolvedValueOnce({ id: actor, orgId, role: "MEMBER" })
    .mockResolvedValueOnce(null);
  expect(
    (await request("/policy-guardrails/seed", "POST", { orgId })).status
  ).toBe(403);
  expect(seed).not.toHaveBeenCalled();
});
test("a missing contact or unrelated client produces a controlled response", async () => {
  storedRole = "ADMIN";
  create.mockRejectedValueOnce({ code: "P2025" });
  expect(
    (
      await request("/policy-guardrails/", "POST", {
        ...custom,
        clientId: outsider,
      })
    ).status
  ).toBe(400);
  change.mockRejectedValueOnce({ code: "P2025" });
  expect(
    (await request(`/clients/members/${id}`, "PATCH", { name: "Guest" })).status
  ).toBe(404);
});

test("the disabled guardrail filter sends an explicit false to storage", async () => {
  for (const isActive of [false, true]) {
    list.mockClear();
    const url = `/policy-guardrails/?orgId=${orgId}&isActive=${isActive}`;
    expect((await request(url)).status).toBe(200);
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ isActive }) })
    );
  }
  list.mockClear();
  expect((await request("/policy-guardrails/?isActive=maybe")).status).toBe(
    422
  );
  expect(list).not.toHaveBeenCalled();
});

test("editing or toggling an inherited rule keeps the former creator out of the response", async () => {
  for (const [suffix, method, body] of [
    ["", "PATCH", { severity: "INFO" }],
    ["/activate", "POST"],
    ["/deactivate", "POST"],
  ] as const) {
    change.mockImplementationOnce(
      async (query?: { omit?: { createdById: boolean } }) =>
        query?.omit?.createdById ? { id } : { id, createdById: outsider }
    );
    const response = await request(
      `/policy-guardrails/${id}${suffix}`,
      method,
      body
    );
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.data).toMatchObject({ id });
    expect(result.data).not.toHaveProperty("createdById");
  }
});
