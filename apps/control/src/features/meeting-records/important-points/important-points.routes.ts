import { Elysia } from "elysia";
import { requireRecordAccess } from "../record-auth";
import { ImportantPointService } from "./important-point.service";
import {
  createImportantPointSchema,
  importantPointIdSchema,
  importantPointQuerySchema,
} from "./important-point.validator";

export const importantPointsRoutes = new Elysia({ prefix: "/important-points" })
  .use(requireRecordAccess)
  .get(
    "/",
    async ({ access, query }) => {
      const points = await ImportantPointService.findAll(access, query);
      return { success: true, data: points };
    },
    { query: importantPointQuerySchema }
  )
  .get(
    "/:id",
    async ({ access, params, set }) => {
      const point = await ImportantPointService.findById(access, params.id);
      if (!point) {
        set.status = 404;
        return { success: false, error: "Important point not found" };
      }
      return { success: true, data: point };
    },
    { params: importantPointIdSchema }
  )
  .post(
    "/",
    async ({ access, body, set }) => {
      try {
        const point = await ImportantPointService.create(access, body);
        return { success: true, data: point };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2003" || err.code === "P2025") {
          set.status = 400;
          return {
            success: false,
            error: "Invalid reference (client, meeting, or speaker)",
          };
        }
        throw e;
      }
    },
    { body: createImportantPointSchema }
  )
  .delete(
    "/:id",
    async ({ access, params, set }) => {
      try {
        await ImportantPointService.delete(access, params.id);
        return { success: true, message: "Important point deleted" };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "Important point not found" };
        }
        throw e;
      }
    },
    { params: importantPointIdSchema }
  );
