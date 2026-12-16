import { sessionManager } from "@larity/stt";
import { getRecording } from "../audio/registry";

import {
  publishParticipantJoin,
  publishSessionStart,
} from "../events/redis/publisher";
import { subscribeSession } from "../events/redis/subscriber";
import { createRealtimeLogger } from "../logger";
import {
  addConnection,
  getSession,
  removeConnection,
} from "../sessions/session";
import { resumeHost } from "./reconnect";
import type { RealtimeSocket } from "./types";

const log = createRealtimeLogger("on-open");

export function onOpen(ws: RealtimeSocket): void {
  const data = ws.data;
  const { sessionId, userId, role } = data;

  const resumed = role === "host" && resumeHost(sessionId);
  addConnection(sessionId, ws);

  if (role === "host") {
    getRecording(sessionId)?.committed.forEach((nextSequence, channel) => {
      if (nextSequence) {
        ws.send(
          JSON.stringify({ type: "audio_recorded", channel, nextSequence })
        );
      }
    });
  }
  const session = getSession(sessionId);
  const isFirstConnection = !!session && session.connections.size === 1;
  const shouldEnsureDeepgramSession =
    role === "host" && !sessionManager.hasSession(sessionId);

  if (shouldEnsureDeepgramSession) {
    const created = sessionManager.createSession(sessionId);
    if (!created) {
      removeConnection(sessionId, userId);
      ws.close();
      log.error(
        { sessionId, userId },
        "Rejected connection: Deepgram session capacity reached"
      );
      return;
    }

    // Dial Deepgram now so the handshake overlaps the client's first audio
    // instead of serializing after it (lazy connect stays as the fallback).
    sessionManager.connectSession(sessionId);
  }

  subscribeSession(sessionId).catch((error) => {
    log.error({ err: error, sessionId }, "Failed to subscribe session");
  });

  log.info({ sessionId, userId, role }, "Connection established");

  if (isFirstConnection && !resumed) {
    publishSessionStart({
      sessionId,
      ts: data.connectedAt,
    }).catch((err) => {
      log.error({ err, sessionId }, "Failed to publish session start");
    });
  }

  publishParticipantJoin({
    sessionId,
    userId,
    name: data.name,
    role,
    ts: data.connectedAt,
  }).catch((err) => {
    log.error({ err, sessionId, userId }, "Failed to publish participant join");
  });
}
