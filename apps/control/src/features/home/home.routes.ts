import { Elysia, t } from "elysia";
import { requireAuth } from "../../middleware/auth";
import { HomeService } from "./home.service";

export const homeRoutes = new Elysia({ prefix: "/home" })
  .use(requireAuth)
  .get("/", async ({ user, set }) => {
    set.headers["cache-control"] = "private, no-store";
    if (!(user?.id && user?.orgId)) {
      set.status = 400;
      return {
        success: false,
        error: "Missing user or org context",
      };
    }

    const data = await HomeService.getHome(user.id, user.orgId);
    return { success: true, data };
  })
  .get(
    "/tasks",
    async ({ user, query, set }) => {
      if (!(user?.id && user?.orgId)) {
        set.status = 400;
        return { success: false, error: "Missing user or org context" };
      }
      const data = await HomeService.getTaskQueue(
        user.id,
        user.orgId,
        query.queue,
        query.offset ?? 0
      );
      return { success: true, data };
    },
    {
      query: t.Object({
        queue: t.Union([t.Literal("upcoming"), t.Literal("overdue")]),
        offset: t.Optional(
          t.Numeric({ minimum: 0, maximum: 100_000, multipleOf: 1 })
        ),
      }),
    }
  );
