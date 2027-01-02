import { Elysia } from "elysia";
import { z } from "zod";
import { createControlLogger } from "../../../logger";
import { requireClientAccess } from "../client-access";
import { PolicyGuardrailService } from "./policy-guardrail.service";
import {
  createPolicyGuardrailSchema,
  policyGuardrailIdSchema,
  policyGuardrailQuerySchema,
  updatePolicyGuardrailSchema,
} from "./policy-guardrail.validator";

const log = createControlLogger("policy-guardrails-routes");

function forbidden(set: { status?: number | string }) {
  set.status = 403;
  return { success: false, error: "Organization access denied" };
}
export const policyGuardrailsRoutes = new Elysia({
  prefix: "/policy-guardrails",
})
  .use(requireClientAccess)
  .get(
    "/",
    async ({ directory, query, set }) => {
      if (query?.orgId && query.orgId !== directory.orgId) {
        return forbidden(set);
      }
      const guardrails = await PolicyGuardrailService.findAll(directory, query);
      return { success: true, data: guardrails };
    },
    { query: policyGuardrailQuerySchema }
  )
  .get(
    "/active",
    async ({ directory, query, set }) => {
      if (!(query?.orgId && query?.clientId)) {
        set.status = 400;
        return {
          success: false,
          error: "Both orgId and clientId are required",
        };
      }
      if (query.orgId !== directory.orgId) {
        return forbidden(set);
      }
      const guardrails = await PolicyGuardrailService.findActiveForClient(
        directory,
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
    async ({ directory, params, set }) => {
      const guardrail = await PolicyGuardrailService.findById(
        directory,
        params.id
      );
      if (!guardrail) {
        set.status = 404;
        return { success: false, error: "Policy guardrail not found" };
      }
      return { success: true, data: guardrail };
    },
    { params: policyGuardrailIdSchema }
  )
  .post(
    "/",
    async ({ directory, body, set }) => {
      if (body.orgId !== directory.orgId) {
        return forbidden(set);
      }
      try {
        const guardrail = await PolicyGuardrailService.create(directory, body);
        return { success: true, data: guardrail };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2003" || err.code === "P2025") {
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
    async ({ directory, body, set }) => {
      if (body.orgId !== directory.orgId) {
        return forbidden(set);
      }
      try {
        const result =
          await PolicyGuardrailService.seedDefaultForOrg(directory);
        if (!result) {
          return forbidden(set);
        }
        return { success: true, data: result };
      } catch (e: unknown) {
        log.error(
          { err: e, orgId: directory.orgId },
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
    async ({ directory, params, body, set }) => {
      try {
        const guardrail = await PolicyGuardrailService.update(
          directory,
          params.id,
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
    async ({ directory, params, set }) => {
      try {
        await PolicyGuardrailService.delete(directory, params.id);
        return { success: true, message: "Policy guardrail deleted" };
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
    async ({ directory, params, set }) => {
      try {
        const guardrail = await PolicyGuardrailService.activate(
          directory,
          params.id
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
    async ({ directory, params, set }) => {
      try {
        const guardrail = await PolicyGuardrailService.deactivate(
          directory,
          params.id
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
