import { Elysia } from "elysia";
import { z } from "zod";
import { prisma } from "../../../lib/prisma";
import { createControlLogger } from "../../../logger";
import { requireAuth, requireOwnerOrAdmin } from "../../../middleware/auth";
import { PolicyGuardrailService } from "./policy-guardrail.service";
import {
  createPolicyGuardrailSchema,
  policyGuardrailIdSchema,
  policyGuardrailQuerySchema,
  updatePolicyGuardrailSchema,
} from "./policy-guardrail.validator";

const log = createControlLogger("policy-guardrails-routes");

export const policyGuardrailsRoutes = new Elysia({
  prefix: "/policy-guardrails",
})
  .use(requireAuth)
  .get(
    "/",
    async ({ query, user, set }) => {
      if (!user?.orgId) {
        set.status = 403;
        return { success: false, error: "Organization required" };
      }
      const guardrails = await PolicyGuardrailService.findAll({
        ...query,
        orgId: user.orgId,
      });
      return { success: true, data: guardrails };
    },
    { query: policyGuardrailQuerySchema }
  )
  .get(
    "/active",
    async ({ query, user, set }) => {
      if (!(user?.orgId && query?.orgId === user.orgId && query?.clientId)) {
        set.status = 400;
        return {
          success: false,
          error: "Both orgId and clientId are required",
        };
      }
      const guardrails = await PolicyGuardrailService.findActiveForClient(
        query.orgId,
        query.clientId
      );
      return { success: true, data: guardrails };
    },
    {
      query: z.object({
        orgId: z.string().uuid(),
        clientId: z.string().uuid(),
      }),
    }
  )
  .get(
    "/:id",
    async ({ params, user, set }) => {
      const guardrail = await PolicyGuardrailService.findById(
        params.id,
        user?.orgId ?? ""
      );
      if (!guardrail) {
        set.status = 404;
        return { success: false, error: "Policy guardrail not found" };
      }
      return { success: true, data: guardrail };
    },
    { params: policyGuardrailIdSchema }
  )
  .use(requireOwnerOrAdmin)
  .post(
    "/",
    async ({ body, user, set }) => {
      if (
        !user?.orgId ||
        body.orgId !== user.orgId ||
        (body.clientId &&
          !(await prisma.client.findFirst({
            where: { id: body.clientId, orgId: user.orgId },
            select: { id: true },
          })))
      ) {
        set.status = 403;
        return {
          success: false,
          error: "Guardrail must belong to your workspace",
        };
      }
      try {
        const guardrail = await PolicyGuardrailService.create({
          ...body,
          createdById: user.id,
        });
        return { success: true, data: guardrail };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2003") {
          set.status = 400;
          return {
            success: false,
            error: "Invalid reference (org, client, or creator)",
          };
        }
        throw e;
      }
    },
    { body: createPolicyGuardrailSchema }
  )
  .post(
    "/seed",
    async ({ body, user, set }) => {
      try {
        const orgId = user?.orgId;
        if (!orgId) {
          set.status = 400;
          return { success: false, error: "User has no organization context" };
        }
        if (body.orgId !== orgId) {
          set.status = 403;
          return {
            success: false,
            error: "Forbidden: cross-org seeding is not allowed",
          };
        }
        const result = await PolicyGuardrailService.seedDefaultForOrg(orgId);
        return { success: true, data: result };
      } catch (e: unknown) {
        log.error(
          { err: e, orgId: user?.orgId },
          "Failed to seed default policy guardrails"
        );
        set.status = 500;
        return {
          success: false,
          error: "Failed to seed default policy guardrails",
        };
      }
    },
    { body: z.object({ orgId: z.string().uuid() }) }
  )
  .patch(
    "/:id",
    async ({ params, body, user, set }) => {
      try {
        const guardrail = await PolicyGuardrailService.update(
          params.id,
          user?.orgId ?? "",
          body
        );
        return { success: true, data: guardrail };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Policy guardrail not found" };
        }
        throw e;
      }
    },
    { params: policyGuardrailIdSchema, body: updatePolicyGuardrailSchema }
  )
  .delete(
    "/:id",
    async ({ params, user, set }) => {
      try {
        await PolicyGuardrailService.delete(params.id, user?.orgId ?? "");
        return {
          success: true,
          data: { id: params.id },
          message: "Policy guardrail deleted",
        };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Policy guardrail not found" };
        }
        throw e;
      }
    },
    { params: policyGuardrailIdSchema }
  )
  .post(
    "/:id/activate",
    async ({ params, user, set }) => {
      try {
        const guardrail = await PolicyGuardrailService.activate(
          params.id,
          user?.orgId ?? ""
        );
        return { success: true, data: guardrail };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Policy guardrail not found" };
        }
        throw e;
      }
    },
    { params: policyGuardrailIdSchema }
  )
  .post(
    "/:id/deactivate",
    async ({ params, user, set }) => {
      try {
        const guardrail = await PolicyGuardrailService.deactivate(
          params.id,
          user?.orgId ?? ""
        );
        return { success: true, data: guardrail };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Policy guardrail not found" };
        }
        throw e;
      }
    },
    { params: policyGuardrailIdSchema }
  );
