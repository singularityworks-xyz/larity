import { Elysia } from "elysia";
import { z } from "zod";
import { requireRecordAccess } from "../record-auth";
import { OpenQuestionService } from "./open-question.service";
import {
  createOpenQuestionSchema,
  openQuestionIdSchema,
  openQuestionQuerySchema,
  updateOpenQuestionSchema,
} from "./open-question.validator";

export const openQuestionsRoutes = new Elysia({ prefix: "/open-questions" })
  .use(requireRecordAccess)
  .get(
    "/",
    async ({ access, query }) => {
      const questions = await OpenQuestionService.findAll(access, query);
      return { success: true, data: questions };
    },
    { query: openQuestionQuerySchema }
  )
  .get(
    "/:id",
    async ({ access, params, set }) => {
      const question = await OpenQuestionService.findById(access, params.id);
      if (!question) {
        set.status = 404;
        return { success: false, error: "Open question not found" };
      }
      return { success: true, data: question };
    },
    { params: openQuestionIdSchema }
  )
  .post(
    "/",
    async ({ access, body, set }) => {
      try {
        const question = await OpenQuestionService.create(access, body);
        return { success: true, data: question };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2003" || err.code === "P2025") {
          set.status = 400;
          return {
            success: false,
            error: "Invalid reference (client, meeting, or assignee)",
          };
        }
        throw e;
      }
    },
    { body: createOpenQuestionSchema }
  )
  .patch(
    "/:id",
    async ({ access, params, body, set }) => {
      try {
        const question = await OpenQuestionService.update(
          access,
          params.id,
          body
        );
        return { success: true, data: question };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Open question not found" };
        }
        throw e;
      }
    },
    { params: openQuestionIdSchema, body: updateOpenQuestionSchema }
  )
  .delete(
    "/:id",
    async ({ access, params, set }) => {
      try {
        await OpenQuestionService.delete(access, params.id);
        return { success: true, message: "Open question deleted" };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Open question not found" };
        }
        throw e;
      }
    },
    { params: openQuestionIdSchema }
  )
  .post(
    "/:id/resolve",
    async ({ access, params, body, set }) => {
      try {
        const question = await OpenQuestionService.resolve(
          access,
          params.id,
          body?.decisionId
        );
        return { success: true, data: question };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Open question not found" };
        }
        throw e;
      }
    },
    {
      params: openQuestionIdSchema,
      body: z.object({ decisionId: z.string().uuid().optional() }).optional(),
    }
  )
  .post(
    "/:id/defer",
    async ({ access, params, set }) => {
      try {
        const question = await OpenQuestionService.defer(access, params.id);
        return { success: true, data: question };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Open question not found" };
        }
        throw e;
      }
    },
    { params: openQuestionIdSchema }
  )
  .post(
    "/:id/reopen",
    async ({ access, params, set }) => {
      try {
        const question = await OpenQuestionService.reopen(access, params.id);
        return { success: true, data: question };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Open question not found" };
        }
        throw e;
      }
    },
    { params: openQuestionIdSchema }
  );
