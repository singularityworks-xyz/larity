/** biome-ignore-all lint/style/noNonNullAssertion: <required for auth> */
import { Elysia } from "elysia";
import { requireAuth } from "../../../middleware/auth";
import { OrgService } from "./org.service";
import {
  createOrgInviteSchema,
  createOrgSchema,
  joinOrgSchema,
  orgIdSchema,
  orgInviteHistoryQuerySchema,
  orgInviteIdSchema,
  orgQuerySchema,
  updateOrgSchema,
} from "./org.validator";
import {
  getHttpStatusForOrgInviteError,
  OrgInviteError,
  orgInviteService,
} from "./org-invite.service";

export const orgsRoutes = new Elysia({ prefix: "/orgs" })
  .use(requireAuth)
  .get(
    "/",
    async ({ query, user }) => {
      const orgs = await OrgService.findAll(user!.id, query);
      return { success: true, data: orgs };
    },
    { query: orgQuerySchema }
  )
  .get(
    "/:id",
    async ({ params, set, user }) => {
      const org = await OrgService.findById(params.id, user!.id);
      if (!org) {
        set.status = 404;
        return { success: false, error: "Org not found" };
      }
      return { success: true, data: org };
    },
    { params: orgIdSchema }
  )
  .post(
    "/",
    async ({ body, user, set }) => {
      try {
        const org = await OrgService.create(body, user!.id);
        return { success: true, data: org };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 409;
          return { success: false, error: "USER_ALREADY_IN_ORG" };
        }
        if (err.code === "P2002") {
          set.status = 409;
          return {
            success: false,
            error: "Organization with this slug already exists",
          };
        }
        throw e;
      }
    },
    { body: createOrgSchema }
  )
  .patch(
    "/:id",
    async ({ params, body, user, set }) => {
      const isOwner = await OrgService.isOwner(params.id, user!.id);
      if (!isOwner) {
        set.status = 403;
        return {
          success: false,
          error: "Only the org owner can update the organization",
        };
      }

      try {
        const org = await OrgService.update(params.id, body, user!.id);
        return { success: true, data: org };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Org not found" };
        }
        if (err.code === "P2002") {
          set.status = 409;
          return {
            success: false,
            error: "Organization with this slug already exists",
          };
        }
        throw e;
      }
    },
    { params: orgIdSchema, body: updateOrgSchema }
  )
  .delete(
    "/:id",
    async ({ params, user, set }) => {
      const isOwner = await OrgService.isOwner(params.id, user!.id);
      if (!isOwner) {
        set.status = 403;
        return {
          success: false,
          error: "Only the org owner can delete the organization",
        };
      }

      try {
        await OrgService.delete(params.id, user!.id);
        return { success: true, message: "Org deleted" };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Org not found" };
        }
        throw e;
      }
    },
    { params: orgIdSchema }
  )
  .post(
    "/:id/invites",
    async ({ params, body, user, set }) => {
      try {
        const invite = await orgInviteService.create(params.id, user!.id, body);
        return {
          success: true,
          data: {
            id: invite.id,
            code: invite.code,
            invitedByUser: invite.invitedByUser && {
              name: invite.invitedByUser.name,
            },
            role: invite.role,
            expiresAt: invite.expiresAt,
            createdAt: invite.createdAt,
          },
        };
      } catch (error) {
        if (error instanceof OrgInviteError) {
          set.status = getHttpStatusForOrgInviteError(error.code);
          return { success: false, error: error.code, message: error.message };
        }
        throw error;
      }
    },
    {
      params: orgIdSchema,
      body: createOrgInviteSchema,
    }
  )
  .get(
    "/:id/invites",
    async ({ params, user, set }) => {
      try {
        const invites = await orgInviteService.list(params.id, user!.id);
        return { success: true, data: invites };
      } catch (error) {
        if (error instanceof OrgInviteError) {
          set.status = getHttpStatusForOrgInviteError(error.code);
          return { success: false, error: error.code, message: error.message };
        }
        throw error;
      }
    },
    {
      params: orgIdSchema,
    }
  )
  .get(
    "/:id/invites/history",
    async ({ params, query, user, set }) => {
      try {
        const invites = await orgInviteService.listHistory(
          params.id,
          user!.id,
          query.after
        );
        return { success: true, data: invites };
      } catch (error) {
        if (error instanceof OrgInviteError) {
          set.status = getHttpStatusForOrgInviteError(error.code);
          return { success: false, error: error.code, message: error.message };
        }
        throw error;
      }
    },
    {
      params: orgIdSchema,
      query: orgInviteHistoryQuerySchema,
    }
  )
  .delete(
    "/invites/:inviteId",
    async ({ params, user, set }) => {
      try {
        await orgInviteService.revoke(params.inviteId, user!.id);
        return { success: true, data: { success: true } };
      } catch (error) {
        if (error instanceof OrgInviteError) {
          set.status = getHttpStatusForOrgInviteError(error.code);
          return { success: false, error: error.code, message: error.message };
        }
        throw error;
      }
    },
    {
      params: orgInviteIdSchema,
    }
  )
  .post(
    "/join",
    async ({ body, user, set }) => {
      try {
        const invite = await orgInviteService.redeem(body.code, user!.id);
        return {
          success: true,
          data: {
            orgId: invite.orgId,
            role: invite.role,
            usedAt: invite.usedAt,
          },
        };
      } catch (error) {
        if (error instanceof OrgInviteError) {
          set.status = getHttpStatusForOrgInviteError(error.code);
          return { success: false, error: error.code, message: error.message };
        }
        throw error;
      }
    },
    {
      body: joinOrgSchema,
    }
  );
