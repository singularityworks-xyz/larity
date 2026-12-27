import { afterAll, beforeEach, expect, mock, test } from "bun:test";

const self = "a".repeat(32);
const peer = "b".repeat(32);
const orgId = "123e4567-e89b-12d3-a456-426614174000";
const otherOrg = "123e4567-e89b-12d3-a456-426614174009";
let actorRole = "MEMBER";
const actor = () => ({ id: self, orgId, role: actorRole });
const update = mock(async () => actor());
const create = mock(async () => actor());
const remove = mock(async () => actor());
const list = mock(async () => []);
const read = mock(async () => ({ ...actor(), email: "member@example.org" }));
const org = { id: orgId, name: "Example" };
const orgRead = mock(async () => org as typeof org | null);
const redeemed = mock(async () => ({ id: "invite", orgId, role: "MEMBER" }));
const invite = mock(async () => ({
  id: "invite",
  orgId,
  role: "MEMBER",
  expiresAt: new Date(Date.now() + 90_000),
  usedAt: null,
}));
const tx = {
  user: { update, findUnique: mock(async () => ({ orgId: null })) },
  org: { create: mock(async () => org) },
  orgInvite: { findUnique: invite, update: redeemed },
};
const prisma = {
  user: { create, delete: remove, update, findMany: list, findUnique: read },
  clientMember: { findMany: list },
  org: { findMany: list, findUnique: orgRead },
  $transaction: <T>(fn: (db: typeof tx) => Promise<T>) => fn(tx),
};
const getSession = mock(async () => ({
  session: { id: "session" },
  user: { id: self, orgId, role: "OWNER" },
}));
mock.module("../../lib/auth", () => ({ auth: { api: { getSession } } }));
mock.module("@larity/db/client", () => ({ prisma }));
const { usersRoutes } = await import("./users/users.routes");
const { orgsRoutes } = await import("./orgs/orgs.routes");
function request(method: string, path: string, body?: object) {
  const routes = path.startsWith("/users") ? usersRoutes : orgsRoutes;
  return routes.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    })
  );
}
beforeEach(() => {
  actorRole = "MEMBER";
  for (const fn of [update, create, remove, list, read, orgRead, redeemed]) {
    fn.mockClear();
  }
});
afterAll(() => mock.restore());

test("a stale owner login cannot grant roles, rewrite login email, provision accounts or delete peers", async () => {
  for (const [method, path, body] of [
    ["PATCH", `/users/${self}`, { role: "ADMIN" }],
    ["PATCH", `/users/${peer}`, { role: "OWNER" }],
    ["PATCH", `/users/${peer}`, { name: "changed" }],
    ["PATCH", `/users/${self}`, { email: "other@example.org" }],
    ["POST", "/users/", { name: "Peer", email: "new@example.org", orgId }],
    ["DELETE", `/users/${peer}`],
  ] as const) {
    expect((await request(method, path, body)).status).toBe(403);
  }
  for (const fn of [update, create, remove]) {
    expect(fn).not.toHaveBeenCalled();
  }
  expect(
    (
      await request("PATCH", `/users/${self}`, {
        name: "New name",
        orgId: otherOrg,
      })
    ).status
  ).toBe(200);
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: self }, data: { name: "New name" } })
  );
});

test("managers can provision and manage non-owner accounts only in their own organization", async () => {
  actorRole = "ADMIN";
  const person = { name: "Peer", email: "peer@example.org" };
  expect(
    (await request("POST", "/users/", { ...person, orgId: otherOrg })).status
  ).toBe(403);
  expect(
    (await request("POST", "/users/", { ...person, role: "OWNER" })).status
  ).toBe(403);
  expect(create).not.toHaveBeenCalled();
  expect((await request("POST", "/users/", person)).status).toBe(200);
  const users = { some: { id: self, role: "ADMIN" } };
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ org: { connect: { id: orgId, users } } }),
    })
  );
  expect(
    (await request("PATCH", `/users/${peer}`, { role: "ADMIN" })).status
  ).toBe(200);
  expect((await request("DELETE", `/users/${peer}`)).status).toBe(200);
  const where = { id: peer, orgId, org: { users }, role: { not: "OWNER" } };
  for (const fn of [update, remove]) {
    expect(fn).toHaveBeenCalledWith(expect.objectContaining({ where }));
  }
});
test("organization settings, directories and client assignments stay in the actor's organization", async () => {
  const users = { some: { id: self } };
  for (const path of [
    "/orgs/",
    `/orgs/${orgId}`,
    "/users/",
    `/users/${peer}/clients`,
  ]) {
    expect((await request("GET", path)).status).toBe(200);
  }
  orgRead.mockResolvedValueOnce(null);
  expect((await request("GET", `/orgs/${otherOrg}`)).status).toBe(404);
  expect(orgRead).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: otherOrg, users } })
  );
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({ where: expect.objectContaining({ users }) })
  );
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ org: { users } }),
    })
  );
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ client: { org: { users } } }),
    })
  );
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: peer, org: { users } } })
  );
});
test("first organization creation and invitation redemption atomically require an unassigned account", async () => {
  expect(
    (await request("POST", "/orgs/", { name: "Example", slug: "example" }))
      .status
  ).toBe(200);
  expect(update).toHaveBeenCalledWith({
    where: { id: self, orgId: null },
    data: { orgId, role: "OWNER" },
  });
  update.mockClear();
  expect(
    (await request("POST", "/orgs/join", { code: "123456ABCDEF" })).status
  ).toBe(200);
  expect(update).toHaveBeenCalledWith({
    where: { id: self, orgId: null },
    data: { orgId, role: "MEMBER" },
  });
  expect(redeemed).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        id: "invite",
        usedAt: null,
        expiresAt: { gt: expect.any(Date) },
      }),
    })
  );
});

test("racing signup and invite claims return a conflict", async () => {
  const stale = { code: "P2025" };
  update.mockRejectedValueOnce(stale);
  expect(
    (await request("POST", "/orgs/", { name: "Example", slug: "example" }))
      .status
  ).toBe(409);
  const join = () => request("POST", "/orgs/join", { code: "123456ABCDEF" });
  update.mockRejectedValueOnce(stale);
  expect((await join()).status).toBe(409);
  expect(redeemed).not.toHaveBeenCalled();
  redeemed.mockRejectedValueOnce(stale);
  expect((await join()).status).toBe(409);
});
