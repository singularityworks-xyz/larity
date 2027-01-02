import { Elysia, status } from "elysia";
import { requireAuth } from "../../../middleware/auth";
import { UserService } from "./user.service";
import { userIdSchema } from "./user.validator";

export const usersRoutes = new Elysia({ prefix: "/users" })
  .use(requireAuth)
  .get(
    "/:id",
    async ({ params, user }) => {
      if (user?.id !== params.id) {
        return status(403, {
          success: false,
          message: "This profile is private.",
        });
      }
      const profile = await UserService.findById(params.id);
      return { success: true, data: profile };
    },
    { params: userIdSchema }
  )
  .get(
    "/:id/clients",
    async ({ params, user }) => {
      if (user?.id !== params.id || !user.orgId) {
        return status(403, {
          success: false,
          message: "These assignments are private.",
        });
      }
      const clients = await UserService.getClientAssignments(
        user.email,
        user.orgId
      );
      return { success: true, data: clients };
    },
    { params: userIdSchema }
  );
