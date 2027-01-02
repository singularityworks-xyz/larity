import { Elysia } from "elysia";
import { z } from "zod";
import { requireAuth, requireOwnerOrAdmin } from "../../middleware/auth";
import { ClientService } from "./client.service";
import {
  clientIdSchema,
  clientQuerySchema,
  createClientRequest,
  updateClientSchema,
} from "./client.validator";
import { ClientMemberService } from "./members/client-member.service";
import {
  clientMemberIdSchema,
  createClientMemberSchema,
  updateClientMemberSchema,
} from "./members/client-member.validator";

export const clientsRoutes = new Elysia({ prefix: "/clients" })
  .use(requireAuth)
  .get(
    "/",
    async ({ query, user, set }) => {
      const orgId = user?.orgId as string | undefined;
      if (!orgId) {
        set.status = 400;
        return {
          success: false,
          error: "ORGANIZATION_REQUIRED",
          message: "You must belong to an organization",
        };
      }

      const clients = await ClientService.findAll({ ...query, orgId });
      return { success: true, data: clients };
    },
    { query: clientQuerySchema }
  )
  .get(
    "/:id",
    async ({ params, user, set }) => {
      const client =
        user?.orgId && (await ClientService.findById(params.id, user.orgId));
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
    async ({ params, user, set }) => {
      if (
        !(user?.orgId && (await ClientService.findById(params.id, user.orgId)))
      ) {
        set.status = 404;
        return { success: false, error: "Client not found" };
      }
      return {
        success: true,
        data: await ClientMemberService.findByClient(params.id),
      };
    },
    { params: clientIdSchema }
  )
  .get(
    "/:id/tasks",
    async ({ params, user, query, set }) => {
      if (
        !(user?.orgId && (await ClientService.findById(params.id, user.orgId)))
      ) {
        set.status = 404;
        return { success: false, error: "Client not found" };
      }
      return {
        success: true,
        data: await ClientService.getTasks(params.id, user.orgId, query),
      };
    },
    { params: clientIdSchema, query: clientQuerySchema }
  )
  .use(requireOwnerOrAdmin)
  .patch(
    "/:id/tasks/:taskId",
    async ({ params, user, body, set }) => {
      const result = await ClientService.setTaskDone(
        params.id,
        user?.orgId ?? "",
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
    async ({ body, user, set }) => {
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

        const client = await ClientService.create({ ...body, orgId });
        return { success: true, data: client };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2002") {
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
    async ({ params, body, user, set }) => {
      try {
        const client = await ClientService.update(
          params.id,
          user?.orgId ?? "",
          body
        );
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
    async ({ params, user, set }) => {
      try {
        await ClientService.delete(params.id, user?.orgId ?? "");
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
    async ({ params, body, user, set }) => {
      if (
        !(user?.orgId && (await ClientService.findById(params.id, user.orgId)))
      ) {
        set.status = 404;
        return { success: false, error: "Client not found" };
      }
      try {
        const member = await ClientMemberService.create({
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
    async ({ params, body, user, set }) => {
      try {
        const member = await ClientMemberService.update(
          params.id,
          body,
          user?.orgId ?? ""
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
    async ({ params, user, set }) => {
      try {
        await ClientMemberService.delete(params.id, user?.orgId ?? "");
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
