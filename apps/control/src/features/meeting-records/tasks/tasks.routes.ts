import { Elysia } from "elysia";
import { requireRecordAccess } from "../record-auth";
import { TaskService } from "./task.service";
import type { TaskQueryInput } from "./task.validator";
import {
  createTaskSchema,
  taskIdSchema,
  taskQuerySchema,
  updateTaskSchema,
} from "./task.validator";

export const tasksRoutes = new Elysia({ prefix: "/tasks" })
  .use(requireRecordAccess)
  .get(
    "/",
    async ({ access, query }) => {
      const tasks = await TaskService.findAll(
        access,
        query as unknown as TaskQueryInput
      );
      return { success: true, data: tasks };
    },
    { query: taskQuerySchema }
  )
  .get(
    "/:id",
    async ({ access, params, set }) => {
      const task = await TaskService.findById(access, params.id);
      if (!task) {
        set.status = 404;
        return { success: false, error: "Task not found" };
      }
      return { success: true, data: task };
    },
    { params: taskIdSchema }
  )
  .post(
    "/",
    async ({ access, body, set }) => {
      try {
        const task = await TaskService.create(access, body);
        return { success: true, data: task };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2003" || err.code === "P2025") {
          set.status = 400;
          return {
            success: false,
            error:
              "Invalid reference (client, meeting, decision, assignee, or creator)",
          };
        }
        throw e;
      }
    },
    { body: createTaskSchema }
  )
  .patch(
    "/:id",
    async ({ access, params, body, set }) => {
      try {
        const task = await TaskService.update(access, params.id, body);
        return { success: true, data: task };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (
          err.code === "P2025" ||
          (e instanceof Error && e.message === "Task not found")
        ) {
          set.status = 404;
          return { success: false, error: "Task not found" };
        }
        if (err.code === "P2003") {
          set.status = 400;
          return {
            success: false,
            error: "Invalid assignee or decision reference",
          };
        }
        throw e;
      }
    },
    { params: taskIdSchema, body: updateTaskSchema }
  )
  .delete(
    "/:id",
    async ({ access, params, set }) => {
      try {
        await TaskService.delete(access, params.id);
        return { success: true, message: "Task deleted" };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (
          err.code === "P2025" ||
          (e instanceof Error && e.message === "Task not found")
        ) {
          set.status = 404;
          return { success: false, error: "Task not found" };
        }
        throw e;
      }
    },
    { params: taskIdSchema }
  )
  .post(
    "/:id/complete",
    async ({ access, params, set }) => {
      try {
        const task = await TaskService.markComplete(access, params.id);
        return { success: true, data: task };
      } catch (e: unknown) {
        const err = e as { code?: string; message?: string };
        if (err.code === "P2025" || err.message === "Task not found") {
          set.status = 404;
          return { success: false, error: "Task not found" };
        }
        throw e;
      }
    },
    { params: taskIdSchema }
  )
  .post(
    "/:id/reopen",
    async ({ access, params, set }) => {
      try {
        const task = await TaskService.markOpen(access, params.id);
        return { success: true, data: task };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (
          err.code === "P2025" ||
          (e instanceof Error && e.message === "Task not found")
        ) {
          set.status = 404;
          return { success: false, error: "Task not found" };
        }
        throw e;
      }
    },
    { params: taskIdSchema }
  )
  .post(
    "/:id/start",
    async ({ access, params, set }) => {
      try {
        const task = await TaskService.markInProgress(access, params.id);
        return { success: true, data: task };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (
          err.code === "P2025" ||
          (e instanceof Error && e.message === "Task not found")
        ) {
          set.status = 404;
          return { success: false, error: "Task not found" };
        }
        throw e;
      }
    },
    { params: taskIdSchema }
  )
  .post(
    "/:id/block",
    async ({ access, params, set }) => {
      try {
        const task = await TaskService.markBlocked(access, params.id);
        return { success: true, data: task };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (
          err.code === "P2025" ||
          (e instanceof Error && e.message === "Task not found")
        ) {
          set.status = 404;
          return { success: false, error: "Task not found" };
        }
        throw e;
      }
    },
    { params: taskIdSchema }
  );
