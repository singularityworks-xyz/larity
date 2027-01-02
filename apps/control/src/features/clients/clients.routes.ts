import { Elysia } from "elysia";
import { z } from "zod";
import { prisma } from "../../lib/prisma";
import { changeImage } from "../identity/settings/identity-settings.routes";
import { ClientService } from "./client.service";
import {
  clientIdSchema,
  clientQuerySchema,
  clientTaskInput,
  clientTaskQuery,
  createClientRequest,
  updateClientSchema,
} from "./client.validator";
import { requireClientAccess } from "./client-access";
import { ClientMemberService } from "./members/client-member.service";
import {
  clientMemberIdSchema,
  createClientMemberSchema,
  updateClientMemberSchema,
} from "./members/client-member.validator";

async function clientImage(
  id: string,
  orgId: string | null | undefined,
  set: { status?: number | string },
  request?: Request
) {
  const client =
    orgId &&
    (await prisma.client.findFirst({
      where: { id, orgId },
      select: { image: true },
    }));
  if (!(client && orgId)) {
    set.status = 404;
    return { success: false, error: "Client not found" };
  }
  return changeImage(
    { scope: "client", ownerId: id },
    request,
    client.image,
    (image) =>
      prisma.client.updateMany({
        where: { id, orgId, image: client.image },
        data: { image },
      })
  );
}

async function contactImage(
  id: string,
  orgId: string | null | undefined,
  set: { status?: number | string },
  request?: Request
) {
  const contact =
    orgId &&
    (await prisma.clientMember.findFirst({
      where: { id, client: { orgId } },
      select: { image: true },
    }));
  if (!(contact && orgId)) {
    set.status = 404;
    return { success: false, error: "Contact not found" };
  }
  return changeImage(
    { scope: "contact", ownerId: id },
    request,
    contact.image,
    (image) =>
      prisma.clientMember.updateMany({
        where: { id, client: { orgId }, image: contact.image },
        data: { image },
      })
  );
}

export const clientsRoutes = new Elysia({ prefix: "/clients" })
  .use(requireClientAccess)
  .get(
    "/",
    async ({ directory, query, user, set }) => {
      const orgId = user?.orgId as string | undefined;
      if (!orgId) {
        set.status = 400;
        return {
          success: false,
          error: "ORGANIZATION_REQUIRED",
          message: "You must belong to an organization",
        };
      }

      const clients = await ClientService.findAll(directory, query);
      return { success: true, data: clients };
    },
    { query: clientQuerySchema }
  )
  .get("/pins", async ({ user }) => {
    const pins = user?.orgId
      ? await prisma.clientPin.findMany({
          where: { userId: user.id, client: { orgId: user.orgId } },
          select: { clientId: true },
        })
      : [];
    return { success: true, data: pins.map(({ clientId }) => clientId) };
  })
  .post(
    "/:id/pin",
    async ({ directory, params, body, user, set }) => {
      if (
        !(user?.orgId && (await ClientService.findById(directory, params.id)))
      ) {
        set.status = 404;
        return { success: false, error: "Client not found" };
      }
      if (body.pinned) {
        await prisma.clientPin.createMany({
          data: { clientId: params.id, userId: user.id },
          skipDuplicates: true,
        });
      } else {
        await prisma.clientPin.deleteMany({
          where: { clientId: params.id, userId: user.id },
        });
      }
      return { success: true, data: body };
    },
    { params: clientIdSchema, body: z.object({ pinned: z.boolean() }) }
  )
  .get(
    "/:id",
    async ({ directory, params, user, set }) => {
      const client =
        user?.orgId && (await ClientService.findById(directory, params.id));
      if (!client) {
        set.status = 404;
        return { success: false, error: "Client not found" };
      }
      return { success: true, data: client };
    },
    { params: clientIdSchema }
  )
  .get(
    "/:id/members",
    async ({ directory, params, user, set }) => {
      if (
        !(user?.orgId && (await ClientService.findById(directory, params.id)))
      ) {
        set.status = 404;
        return { success: false, error: "Client not found" };
      }
      return {
        success: true,
        data: await ClientMemberService.findByClient(directory, params.id),
      };
    },
    { params: clientIdSchema }
  )
  .get(
    "/:id/tasks",
    async ({ directory, params, user, query, set }) => {
      if (
        !(user?.orgId && (await ClientService.findById(directory, params.id)))
      ) {
        set.status = 404;
        return { success: false, error: "Client not found" };
      }
      return {
        success: true,
        data: await ClientService.getTasks(params.id, directory, query),
      };
    },
    { params: clientIdSchema, query: clientTaskQuery }
  )
  .get(
    "/:id/overview",
    async ({ directory, user, params, set }) => {
      const data =
        user?.orgId && (await ClientService.overview(directory, params.id));
      if (!data) {
        set.status = 404;
        return { success: false, error: "Client not found" };
      }
      return { success: true, data };
    },
    { params: clientIdSchema }
  )
  .onBeforeHandle(({ directory, set }) => {
    if (!directory.manager) {
      set.status = 403;
      return { success: false, error: "Workspace manager required" };
    }
  })
  .put(
    "/:id/image",
    ({ params, user, request, set }) =>
      clientImage(params.id, user?.orgId, set, request),
    { params: clientIdSchema, parse: "none" }
  )
  .delete(
    "/:id/image",
    ({ params, user, set }) => clientImage(params.id, user?.orgId, set),
    { params: clientIdSchema }
  )
  .put(
    "/members/:id/image",
    ({ params, user, request, set }) =>
      contactImage(params.id, user?.orgId, set, request),
    { params: clientMemberIdSchema, parse: "none" }
  )
  .delete(
    "/members/:id/image",
    ({ params, user, set }) => contactImage(params.id, user?.orgId, set),
    { params: clientMemberIdSchema }
  )
  .post(
    "/:id/tasks",
    async ({ directory, params, body, user, set }) => {
      if (
        !(user?.orgId && (await ClientService.findById(directory, params.id)))
      ) {
        set.status = 404;
        return { success: false, error: "Client not found" };
      }
      return {
        success: true,
        data: await ClientService.createTask(params.id, user.id, body),
      };
    },
    { params: clientIdSchema, body: clientTaskInput }
  )
  .put(
    "/:id/tasks/:taskId",
    async ({ directory, params, body, set }) => {
      const result = await ClientService.updateTask(
        params.id,
        directory,
        params.taskId,
        body
      );
      if (!result.count) {
        set.status = 404;
        return { success: false, error: "Task not found" };
      }
      return { success: true, data: { updated: true } };
    },
    {
      params: clientIdSchema.extend({ taskId: z.uuid() }),
      body: clientTaskInput,
    }
  )
  .patch(
    "/:id/tasks/:taskId",
    async ({ directory, params, body, set }) => {
      const result = await ClientService.setTaskDone(
        params.id,
        directory,
        params.taskId,
        body.done
      );
      if (!result.count) {
        set.status = 404;
        return { success: false, error: "Task not found" };
      }
      return { success: true, data: { done: body.done } };
    },
    {
      params: clientIdSchema.extend({ taskId: z.uuid() }),
      body: z.object({ done: z.boolean() }),
    }
  )
  .post(
    "/",
    async ({ directory, body, user, set }) => {
      try {
        const orgId = user?.orgId as string | undefined;
        if (!orgId) {
          set.status = 400;
          return {
            success: false,
            error: "ORGANIZATION_REQUIRED",
            message: "You must belong to an organization",
          };
        }

        const client = await ClientService.create(directory, body);
        return { success: true, data: client };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2002") {
          const prior =
            body.requestId &&
            user?.orgId &&
            (await ClientService.findCreated(directory, body.requestId));
          if (prior && prior.name === body.name) {
            return { success: true, data: prior };
          }
          set.status = 409;
          return {
            success: false,
            error: "Client with this slug already exists in the org",
          };
        }
        if (err.code === "P2003") {
          set.status = 400;
          return { success: false, error: "Invalid org reference" };
        }
        throw e;
      }
    },
    { body: createClientRequest }
  )
  .patch(
    "/:id",
    async ({ directory, params, body, set }) => {
      try {
        const client = await ClientService.update(directory, params.id, body);
        return { success: true, data: client };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Client not found" };
        }
        if (err.code === "P2002") {
          set.status = 409;
          return {
            success: false,
            error: "Client with this slug already exists in the org",
          };
        }
        throw e;
      }
    },
    { params: clientIdSchema, body: updateClientSchema }
  )
  .delete(
    "/:id",
    async ({ directory, params, set }) => {
      try {
        await ClientService.delete(directory, params.id);
        return { success: true, message: "Client deleted" };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Client not found" };
        }
        throw e;
      }
    },
    { params: clientIdSchema }
  )
  .post(
    "/:id/members",
    async ({ directory, params, body, user, set }) => {
      if (
        !(user?.orgId && (await ClientService.findById(directory, params.id)))
      ) {
        set.status = 404;
        return { success: false, error: "Client not found" };
      }
      try {
        const member = await ClientMemberService.create(directory, {
          ...body,
          clientId: params.id,
        });
        return { success: true, data: member };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2002") {
          set.status = 409;
          return {
            success: false,
            error: "A contact with this email already exists for this client",
          };
        }
        if (err.code === "P2003") {
          set.status = 400;
          return { success: false, error: "Invalid client reference" };
        }
        throw e;
      }
    },
    {
      params: clientIdSchema,
      body: createClientMemberSchema.omit({ clientId: true }),
    }
  )
  .patch(
    "/members/:id",
    async ({ directory, params, body, set }) => {
      try {
        const member = await ClientMemberService.update(
          directory,
          params.id,
          body
        );
        return { success: true, data: member };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Client contact not found" };
        }
        if (err.code === "P2002") {
          set.status = 409;
          return {
            success: false,
            error: "A contact with this email already exists for this client",
          };
        }
        throw e;
      }
    },
    { params: clientMemberIdSchema, body: updateClientMemberSchema }
  )
  .delete(
    "/members/:id",
    async ({ directory, params, set }) => {
      try {
        await ClientMemberService.delete(directory, params.id);
        return { success: true, message: "Contact removed from client" };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Client contact not found" };
        }
        throw e;
      }
    },
    { params: clientMemberIdSchema }
  );
