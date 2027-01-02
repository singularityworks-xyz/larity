import { prisma } from "@larity/db/client";
import { redis } from "@larity/db/redis";
import { Elysia, t } from "elysia";
import { addAdminRoutes } from "./admin/admin";
import { admitHost, getRecording } from "./audio/registry";
import { env } from "./env";
import type { ReadAudience } from "./events/redis/alert-audience";
import {
  ensureSessionSubscription,
  sessionSubscribed,
} from "./events/redis/subscriber";
import { createRealtimeLogger } from "./logger";
import { validateSession } from "./sessions/validate-session";
import { onClose } from "./transport/on-close";
import { onDrain } from "./transport/on-drain";
import { onMessage } from "./transport/on-message";
import { onOpen } from "./transport/on-open";
import type { RealtimeSocket } from "./transport/types";

const log = createRealtimeLogger("server");

const WEBSOCKET_MAX_PAYLOAD_BYTES = 64 * 1024;
const WEBSOCKET_IDLE_TIMEOUT_SECONDS = 600;

export function startServer(
  validate = validateSession,
  hasOwner = (id: string) => Boolean(getRecording(id)),
  readAudience?: ReadAudience
): Promise<{ stop: () => void }> {
  return new Promise((resolve, reject) => {
    try {
      const app = new Elysia({
        websocket: {
          maxPayloadLength: WEBSOCKET_MAX_PAYLOAD_BYTES,
          idleTimeout: WEBSOCKET_IDLE_TIMEOUT_SECONDS,
        },
      }).derive(async ({ query }) => {
        const sessionValidation = query?.sessionId
          ? await validate(
              query.sessionId,
              query.userId,
              query.role,
              query.ticket
            )
          : null;
        return {
          sessionValidation: sessionValidation ?? null,
          unavailable: sessionValidation === undefined,
        };
      });

      // biome-ignore lint/suspicious/noExplicitAny: complex Elysia generic types
      addAdminRoutes(app as any);

      app.get("/health", async ({ set }) => {
        try {
          await Promise.all([redis.ping(), prisma.$queryRaw`SELECT 1`]);
          return { status: "ok" };
        } catch {
          set.status = 503;
          return { status: "unavailable" };
        }
      });
      app.ws("/*", {
        query: t.Object({
          sessionId: t.String({ error: "Missing sessionId query parameter" }),
          userId: t.String({ error: "Missing userId query parameter" }),
          role: t.Union([t.Literal("host"), t.Literal("participant")], {
            error: "Role must be 'host' or 'participant'",
          }),
          ticket: t.String(),
          name: t.Optional(t.String()),
        }),

        async beforeHandle({ sessionValidation, unavailable, query, set }) {
          if (unavailable) {
            set.status = 503;
            return "Session store unavailable";
          }
          if (!sessionValidation) {
            set.status = 401;
            return "Invalid or expired session";
          }
          // A failed subscription must not start the recording lease or its idle timeout.
          if (!(await ensureSessionSubscription(query.sessionId))) {
            set.status = 503;
            return "Meeting events unavailable";
          }
          if (
            query.role === "host"
              ? !(await admitHost(query.sessionId, sessionValidation))
              : !hasOwner(query.sessionId)
          ) {
            set.status = 503;
            return "Meeting owner unavailable";
          }
        },

        open(socket) {
          const { sessionId, userId, role, name } = socket.data.query;
          const orgId = socket.data.sessionValidation?.orgId;
          if (!(orgId && sessionSubscribed(sessionId))) {
            socket.close(1013, "Meeting events unavailable");
            return;
          }
          const now = Date.now();

          Object.assign(socket.data, {
            sessionId,
            userId,
            name: name ?? "",
            role,
            orgId,
            connectedAt: now,
            lastFrameTs: now,
          });

          onOpen(socket as unknown as RealtimeSocket, readAudience);
        },

        message(socket, message) {
          onMessage(
            socket as unknown as RealtimeSocket,
            message as string | Buffer | Uint8Array
          );
        },

        drain(socket) {
          onDrain(socket as unknown as RealtimeSocket);
        },

        close(socket, code, message) {
          onClose(socket as unknown as RealtimeSocket, code, message);
        },
      });

      app.listen(env.PORT, (server) => {
        if (server) {
          log.info({ port: env.PORT }, "WebSocket server listening");
          resolve(app);
        } else {
          reject(new Error(`Failed to bind to port ${env.PORT}`));
        }
      });
    } catch (error) {
      reject(error);
    }
  });
}

export function stopServer(app: { stop: () => void }): void {
  app.stop();
  log.info("WebSocket server stopped");
}
