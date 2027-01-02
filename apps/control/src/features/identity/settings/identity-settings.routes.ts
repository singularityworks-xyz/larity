import { Elysia, status } from "elysia";
import { z } from "zod";
import { prisma } from "../../../lib/prisma";
import { requireAuth } from "../../../middleware/auth";
import {
  ImageUploadError,
  removeSettingsImage,
  storeSettingsImage,
} from "./settings-images";

const profileSelect = { name: true, image: true, timezone: true } as const;
const workspaceSelect = { id: true, name: true, image: true } as const;
const manageRoles = ["OWNER", "ADMIN"] as const;
const workspaceParams = z.object({ id: z.uuid() });
const memberParams = workspaceParams.extend({
  userId: z.string().min(1).max(64),
});
const name = z.string().trim().min(1, "Enter a name.").max(100);

function success<T>(data: T) {
  return { success: true, data };
}

function forbidden() {
  return status(403, {
    success: false,
    message: "You don’t have permission to make this change.",
  });
}

function manager(id: string, userId: string) {
  return prisma.user.findFirst({
    where: { id: userId, orgId: id, role: { in: [...manageRoles] } },
    select: { role: true },
  });
}

export async function changeImage(
  owner: Parameters<typeof storeSettingsImage>[1],
  request: Request | undefined,
  previous: string | null,
  save: (image: string | null) => Promise<{ count: number }>
) {
  let image: string | null;
  try {
    image = request ? await storeSettingsImage(request, owner) : null;
  } catch (error) {
    if (error instanceof ImageUploadError) {
      return status(error.status, { success: false, message: error.message });
    }
    throw error;
  }
  let result: { count: number };
  try {
    result = await save(image);
  } catch (error) {
    await removeSettingsImage(owner, image);
    throw error;
  }
  if (!result.count) {
    await removeSettingsImage(owner, image);
    return status(409, {
      success: false,
      message: "The image or your access changed. Refresh and try again.",
    });
  }
  await removeSettingsImage(owner, previous);
  return success({ image });
}

async function workspaceImage(id: string, actorId: string, request?: Request) {
  if (!(await manager(id, actorId))) {
    return forbidden();
  }
  const org = await prisma.org.findUnique({
    where: { id },
    select: { image: true },
  });
  if (!org) {
    return forbidden();
  }
  return changeImage(
    { scope: "workspace", ownerId: id },
    request,
    org.image,
    (image) =>
      prisma.org.updateMany({
        where: {
          id,
          image: org.image,
          users: { some: { id: actorId, role: { in: [...manageRoles] } } },
        },
        data: { image },
      })
  );
}

async function accountImage(actorId: string, request?: Request) {
  const account = await prisma.user.findUnique({
    where: { id: actorId },
    select: { image: true },
  });
  if (!account) {
    return forbidden();
  }
  return changeImage(
    { scope: "account", ownerId: actorId },
    request,
    account.image,
    (image) =>
      prisma.user.updateMany({
        where: { id: actorId, image: account.image },
        data: { image },
      })
  );
}

async function changeMember(
  orgId: string,
  actorId: string,
  userId: string,
  role?: "ADMIN" | "MEMBER"
) {
  if (userId === actorId) {
    return forbidden();
  }
  const actor = await manager(orgId, actorId);
  if (!actor || (role && actor.role !== "OWNER")) {
    return forbidden();
  }
  const changed = await prisma.$transaction(async (tx) => {
    const result = await tx.user.updateMany({
      where: {
        id: userId,
        orgId,
        role: { in: actor.role === "OWNER" ? ["ADMIN", "MEMBER"] : ["MEMBER"] },
        org: { users: { some: { id: actorId, role: actor.role } } },
      },
      data: role ? { role } : { orgId: null, role: "MEMBER" },
    });
    if (result.count && !role) {
      await tx.session.deleteMany({ where: { userId } });
    }
    return result.count;
  });
  return changed ? success({ changed: true }) : forbidden();
}

const timezone = z
  .string()
  .max(100)
  .refine((zone) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  }, "Choose a valid time zone.");

export const identitySettingsRoutes = new Elysia()
  .use(requireAuth)
  .get("/account", async ({ user }) => {
    if (!user) {
      return forbidden();
    }
    return success(
      await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: profileSelect,
      })
    );
  })
  .patch(
    "/account",
    async ({ user, body }) => {
      if (!user) {
        return forbidden();
      }
      return success(
        await prisma.user.update({
          where: { id: user.id },
          data: body,
          select: profileSelect,
        })
      );
    },
    { body: z.object({ name, timezone: timezone.nullable() }) }
  )
  .put(
    "/account/image",
    ({ user, request }) =>
      user ? accountImage(user.id, request) : forbidden(),
    { parse: "none" }
  )
  .delete("/account/image", ({ user }) =>
    user ? accountImage(user.id) : forbidden()
  )
  .patch(
    "/workspace/:id",
    async ({ params, body, user }) => {
      if (!(user && (await manager(params.id, user.id)))) {
        return forbidden();
      }
      return success(
        await prisma.org.update({
          where: {
            id: params.id,
            users: { some: { id: user.id, role: { in: [...manageRoles] } } },
          },
          data: body,
          select: workspaceSelect,
        })
      );
    },
    { params: workspaceParams, body: z.object({ name }) }
  )
  .put(
    "/workspace/:id/image",
    ({ params, user, request }) =>
      user ? workspaceImage(params.id, user.id, request) : forbidden(),
    { params: workspaceParams, parse: "none" }
  )
  .delete(
    "/workspace/:id/image",
    ({ params, user }) =>
      user ? workspaceImage(params.id, user.id) : forbidden(),
    { params: workspaceParams }
  )
  .get(
    "/workspace/:id/members",
    async ({ params, user }) => {
      if (!(user && (await manager(params.id, user.id)))) {
        return forbidden();
      }
      return success(
        await prisma.user.findMany({
          where: { orgId: params.id },
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
            role: true,
          },
          orderBy: [{ role: "asc" }, { name: "asc" }, { id: "asc" }],
        })
      );
    },
    { params: workspaceParams }
  )
  .patch(
    "/workspace/:id/members/:userId",
    ({ params, user, body }) =>
      user
        ? changeMember(params.id, user.id, params.userId, body.role)
        : forbidden(),
    {
      params: memberParams,
      body: z.object({ role: z.enum(["ADMIN", "MEMBER"]) }),
    }
  )
  .delete(
    "/workspace/:id/members/:userId",
    ({ params, user }) =>
      user ? changeMember(params.id, user.id, params.userId) : forbidden(),
    { params: memberParams }
  );
