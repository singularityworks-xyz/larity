import { Elysia } from "elysia";
import { requireAuth } from "../../middleware/auth";
import { recordAccess } from "./record-access";

export const requireRecordAccess = new Elysia({ name: "meeting-record-access" })
  .use(requireAuth)
  .derive({ as: "scoped" }, ({ user, set }) => {
    set.headers["cache-control"] = "private, no-store";
    return { access: recordAccess(user?.id ?? "") };
  })
  .onBeforeHandle({ as: "scoped" }, ({ user, set }) => {
    if (!user?.id) {
      set.status = 401;
      return { success: false, error: "Unauthorized" };
    }
  });
