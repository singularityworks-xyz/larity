import { closeRecording } from "../audio/registry";
import { publishParticipantLeave } from "../events/redis/publisher";
import { unsubscribeSession } from "../events/redis/subscriber";
import { createRealtimeLogger } from "../logger";
import {
  getConnection,
  isActiveConnection,
  removeConnection,
} from "../sessions/session";
import { closeAlertReceipts } from "./alert-receipts";
import { waitForHost } from "./reconnect";
import type { RealtimeSocket } from "./types";

const log = createRealtimeLogger("on-close");

export function onClose(
  ws: RealtimeSocket,
  code: number,
  _message: string
): void {
  const data = ws.data;
  const { sessionId, userId, role, connectedAt } = data;

  // P5.2: a replaced socket's close must not run teardown against the live
  // session. Capture identity before removal, since removal deletes it.
  const wasActive = isActiveConnection(sessionId, userId, ws);

  if (wasActive && role === "host" && code !== 1000) {
    closeAlertReceipts(getConnection(sessionId, userId));
    waitForHost(ws, () => onClose(ws, 1000, "host reconnect timeout"));
    return;
  }
  const sessionRemoved = removeConnection(sessionId, userId, ws);

  if (sessionRemoved) {
    unsubscribeSession(sessionId).catch((err) => {
      log.error({ err, sessionId }, "Failed to unsubscribe session");
    });
  }

  const now = Date.now();
  const duration = now - connectedAt;

  log.info({ sessionId, userId, role, code, duration }, "Connection closed");

  if (!(wasActive || sessionRemoved)) {
    log.info(
      { sessionId, userId },
      "Ignoring stale socket close — active session untouched"
    );
    return;
  }

  publishParticipantLeave({
    sessionId,
    userId,
    ts: now,
  }).catch((err) => {
    log.error(
      { err, sessionId, userId },
      "Failed to publish participant leave"
    );
  });

  if (role === "host") {
    closeRecording(sessionId).catch((err) =>
      log.error({ err, sessionId }, "Recording drain failed")
    );
  }
}
