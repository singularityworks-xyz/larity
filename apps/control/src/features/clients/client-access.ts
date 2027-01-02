import { Elysia } from "elysia";
import { prisma } from "../../lib/prisma";
import { requireAuth } from "../../middleware/auth";

export async function clientAccess(id: string) {
  const actor = id
    ? await prisma.user.findUnique({
        where: { id },
        select: { orgId: true, role: true },
      })
    : null;
  const orgId = actor?.orgId ?? "";
  const role = actor?.role ?? "MEMBER";
  const org = { users: { some: { id, role } } };
  return {
    userId: id,
    orgId,
    manager: role === "OWNER" || role === "ADMIN",
    client: { orgId, org },
    // Built-in policies have no creator. Organization policies have no client.
    policy: {
      orgId,
      org,
      AND: [{ OR: [{ clientId: null }, { client: { orgId } }] }],
    },
  };
}
export type ClientAccess = Awaited<ReturnType<typeof clientAccess>>;

export const requireClientAccess = new Elysia({ name: "client-access" })
  .use(requireAuth)
  .derive({ as: "scoped" }, async ({ user, set }) => {
    set.headers["cache-control"] = "private, no-store";
    return { directory: await clientAccess(user?.id ?? "") };
  })
  .onBeforeHandle({ as: "scoped" }, ({ directory, set }) => {
    if (!directory.orgId) {
      set.status = 403;
      return { success: false, error: "Organization required" };
    }
  });
