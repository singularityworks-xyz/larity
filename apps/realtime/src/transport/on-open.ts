import { sessionManager } from "@larity/stt";
import { getRecording } from "../audio/registry";
import type { ReadAudience } from "../events/redis/alert-audience";
import { confirmConnection } from "../events/redis/participant-access";
import {
  publishParticipantJoin,
  publishSessionStart,
} from "../events/redis/publisher";
import { subscribeSession } from "../events/redis/subscriber";
import { createRealtimeLogger } from "../logger";
import { addConnection, getSession } from "../sessions/session";
import { resumeHost } from "./reconnect";
import type { RealtimeSocket } from "./types";

const log = createRealtimeLogger("on-open");

export function onOpen(ws: RealtimeSocket, read?: ReadAudience): void {
  const data = ws.data;
  const { sessionId, userId, role } = data;

  const resumed = role === "host" && resumeHost(sessionId);
  addConnection(sessionId, ws);
  const confirmation = confirmConnection(ws, subscribeSession(sessionId), read);

  if (role === "host") {
    const recorder = getRecording(sessionId);
    recorder?.committed.forEach((nextSequence, channel) => {
      if (nextSequence) {
        ws.send(
          JSON.stringify({ type: "audio_recorded", channel, nextSequence })
        );
      }
    });
    if (recorder) {
      ws.send(
        JSON.stringify({
          type: "audio_ready",
          nextSequence: recorder.timeline.cursors,
        })
      );
    }
  }
  const session = getSession(sessionId);
  const isFirstConnection = !!session && session.connections.size === 1;
  if (role === "host" && !resumed) {
    sessionManager.connectSession(sessionId);
  }

  confirmation.catch((error) => {
    log.error({ err: error, sessionId }, "Failed to confirm meeting access");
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
