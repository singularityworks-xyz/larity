import { Elysia } from "elysia";
import { ClientService } from "./client.service";
import {
  clientIdSchema,
  clientQuerySchema,
  createClientSchema,
  updateClientSchema,
} from "./client.validator";
import { requireClientAccess } from "./client-access";
import { ClientMemberService } from "./members/client-member.service";
import {
  clientMemberIdSchema,
  createClientMemberSchema,
  updateClientMemberSchema,
} from "./members/client-member.validator";

export const clientsRoutes = new Elysia({ prefix: "/clients" })
  .use(requireClientAccess)
  .get(
    "/",
    async ({ directory, query }) => {
      const clients = await ClientService.findAll(directory, query);
      return { success: true, data: clients };
    },
    { query: clientQuerySchema }
  )
  .get(
    "/:id",
    async ({ directory, params, set }) => {
      const client = await ClientService.findById(directory, params.id);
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
    async ({ directory, params }) => {
      const members = await ClientMemberService.findByClient(
        directory,
        params.id
      );
      return { success: true, data: members };
    },
    { params: clientIdSchema }
  )
  .onBeforeHandle(({ directory, set }) => {
    if (!directory.manager) {
      set.status = 403;
      return {
        success: false,
        error: "This action requires OWNER or ADMIN role",
      };
    }
  })
  .post(
    "/",
    async ({ directory, body, set }) => {
      try {
        const client = await ClientService.create(directory, body);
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
        if (err.code === "P2003" || err.code === "P2025") {
          set.status = 400;
          return { success: false, error: "Invalid org reference" };
        }
        throw e;
      }
    },
    { body: createClientSchema.omit({ orgId: true }) }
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
    async ({ directory, params, body, set }) => {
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
        if (err.code === "P2003" || err.code === "P2025") {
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
