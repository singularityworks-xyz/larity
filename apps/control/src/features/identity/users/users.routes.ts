import { Elysia } from "elysia";
import { requireAuth } from "../../../middleware/auth";
import { UserService } from "./user.service";
import {
  createUserSchema,
  updateUserSchema,
  userIdSchema,
  userQuerySchema,
} from "./user.validator";

function forbidden(set: { status?: number | string }) {
  set.status = 403;
  return { success: false, error: "Forbidden" };
}

export const usersRoutes = new Elysia({ prefix: "/users" })
  .use(requireAuth)
  .get(
    "/",
    async ({ query, set, user: actor }) => {
      if (!actor?.id) {
        return forbidden(set);
      }
      const users = await UserService.findAll(actor.id, query);
      return { success: true, data: users };
    },
    { query: userQuerySchema }
  )
  .get(
    "/:id",
    async ({ params, set, user: actor }) => {
      if (!actor?.id) {
        return forbidden(set);
      }
      const user = await UserService.findById(params.id, actor.id);
      if (!user) {
        set.status = 404;
        return { success: false, error: "User not found" };
      }
      return { success: true, data: user };
    },
    { params: userIdSchema }
  )
  .get(
    "/:id/clients",
    async ({ params, set, user: actor }) => {
      if (!actor?.id) {
        return forbidden(set);
      }
      const user = await UserService.findById(params.id, actor.id);
      if (!user) {
        set.status = 404;
        return { success: false, error: "User not found" };
      }
      const clients = await UserService.getClientAssignments(
        user.email,
        actor.id
      );
      return { success: true, data: clients };
    },
    { params: userIdSchema }
  )
  .post(
    "/",
    async ({ body, set, user: actor }) => {
      if (!actor?.id) {
        return forbidden(set);
      }
      try {
        const user = await UserService.create(body, actor.id);
        if (!user) {
          return forbidden(set);
        }
        return { success: true, data: user };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2002") {
          set.status = 409;
          return { success: false, error: "Email already exists" };
        }
        if (err.code === "P2025") {
          return forbidden(set);
        }
        if (err.code === "P2003") {
          set.status = 400;
          return { success: false, error: "Invalid org reference" };
        }
        throw e;
      }
    },
    { body: createUserSchema }
  )
  .patch(
    "/:id",
    async ({ params, body, set, user: actor }) => {
      if (!actor?.id) {
        return forbidden(set);
      }
      try {
        const user = await UserService.update(params.id, body, actor.id);
        if (!user) {
          return forbidden(set);
        }
        return { success: true, data: user };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "User not found" };
        }
        if (err.code === "P2002") {
          set.status = 409;
          return { success: false, error: "Email already exists" };
        }
        throw e;
      }
    },
    { params: userIdSchema, body: updateUserSchema }
  )
  .delete(
    "/:id",
    async ({ params, set, user: actor }) => {
      if (!actor?.id) {
        return forbidden(set);
      }
      try {
        if (!(await UserService.delete(params.id, actor.id))) {
          return forbidden(set);
        }
        return { success: true, message: "User deleted" };
      } catch (e: unknown) {
        const err = e as { code?: string };
        if (err.code === "P2025") {
          set.status = 404;
          return { success: false, error: "User not found" };
        }
        throw e;
      }
    },
    { params: userIdSchema }
  );
