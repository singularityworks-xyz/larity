import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { sessionManager } from "@larity/stt";
import { closeStreamer } from "../audio/registry";
import {
  publishParticipantLeave,
  publishSessionEnd,
} from "../events/redis/publisher";
import { unsubscribeSession } from "../events/redis/subscriber";
import { createRealtimeLogger } from "../logger";
import {
  getSession,
  isActiveConnection,
  removeConnection,
} from "../sessions/session";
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

  const currentSession = getSession(sessionId);
  const isSessionEmpty = !!sessionRemoved;

  if (role === "host" || isSessionEmpty) {
    // closeSession internally cleans up STT connections and schedules asynchronous cleanup tasks,
    // so a direct await is unnecessary/redundant here.
    sessionManager.closeSession(sessionId);

    const sessionData = sessionRemoved || currentSession;
    const sessionDuration = sessionData ? now - sessionData.startedAt : 0;

    publishSessionEnd({
      sessionId,
      ts: now,
      duration: sessionDuration,
    }).catch((err) => {
      log.error({ err, sessionId }, "Failed to publish session end");
    });

    closeStreamer(sessionId)
      .then(async (manifest) => {
        if (!manifest) {
          log.warn(
            { sessionId },
            "No audio manifest generated. Post-meeting transcription job skipped."
          );
          return;
        }
        log.info(
          { sessionId },
          "Audio persistence streamer closed. Triggering transcription job..."
        );
        try {
          const { transcribeQueue } = await import("@larity/jobs");
          const meetingId = await redis.hget(
            redisKeys.meetingSession(sessionId),
            "meetingId"
          );
          if (!meetingId) {
            log.error(
              { sessionId },
              "Cannot trigger transcribe job: meetingId not found in Redis"
            );
            return;
          }
          const payload = {
            sessionId,
            orgId: manifest.orgId,
            meetingId,
            s3Prefix: `${manifest.orgId}/${manifest.sessionId}`,
          };
          await transcribeQueue.add("meeting.transcribe", payload);
          log.info(
            { sessionId, meetingId },
            "Transcription job triggered successfully"
          );
        } catch (jobErr) {
          log.error(
            { err: jobErr, sessionId },
            "Failed to trigger post-meeting transcription job"
          );
        }
      })
      .catch((err) => {
        log.error(
          { err, sessionId },
          "Failed to close audio persistence streamer"
        );
      });
  }
}
