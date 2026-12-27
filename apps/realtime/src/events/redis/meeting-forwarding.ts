import { alertPriority, personalCategory } from "@larity/contracts/alerts";
import { broadcast } from "../../sessions/session";
import { forwardAlert, type ReadAudience } from "./alert-audience";

/**
 * Forward meeting processed events to WebSocket clients.
 * Channel shape: `meeting.processed.{sessionId}`.
 *
 * P5.1: the publisher includes `type: "meeting_processed"`, so the payload
 * is forwarded verbatim.
 */
export function handleProcessedChannel(
  channel: string,
  message: string
): boolean {
  if (!channel.startsWith("meeting.processed.")) {
    return false;
  }

  const parts = channel.split(".");
  const sessionId = parts[2];
  if (!sessionId) {
    return true;
  }

  broadcast(sessionId, message);
  return true;
}

export function handleBroadcastSessionChannel(
  channel: string,
  message: string
): boolean {
  const isBroadcastChannel = [
    "meeting.utterance.",
    "meeting.topic.",
    "meeting.ledger.",
    "meeting.speaker_identity_guessed.",
  ].some((prefix) => channel.startsWith(prefix));

  if (!isBroadcastChannel) {
    return false;
  }

  const sessionId = channel.split(".")[2];
  if (!sessionId) {
    return true;
  }

  broadcast(sessionId, message);
  return true;
}

export function handleSystemEventChannel(
  channel: string,
  message: string
): boolean {
  if (!channel.startsWith("meeting.system_event.")) {
    return false;
  }

  const parts = channel.split(".");
  const sessionId = parts[2];
  if (!sessionId) {
    return true;
  }

  broadcast(sessionId, message);
  return true;
}

function allowedAlert(message: string, sessionId: string, recipient?: string) {
  try {
    const alert = JSON.parse(message);
    if (!alert || typeof alert.id !== "string" || !alert.id) {
      return false;
    }
    if (alert.sessionId !== undefined && alert.sessionId !== sessionId) {
      return false;
    }
    if (alert.type === "alert_retracted") {
      return Object.keys(alert).every((k) => k === "type" || k === "id");
    }
    if (alert.type !== "alert") {
      return false;
    }
    const category = alert.category ?? alert.alertType;
    if (alert.alertType !== undefined && alert.alertType !== category) {
      return false;
    }
    if (
      alert.grouped &&
      (alert.sessionId !== sessionId ||
        typeof category !== "string" ||
        !Object.hasOwn(alertPriority, category))
    ) {
      return false;
    }
    if (alert.targetUserId && alert.targetUserId !== recipient) {
      return false;
    }
    if (personalCategory(category)) {
      return (
        !!recipient &&
        alert.routing === "personal" &&
        recipient === alert.targetUserId &&
        alert.speaker?.type === "TEAM" &&
        typeof alert.speaker.confidence === "number" &&
        alert.speaker.confidence > 0 &&
        alert.speaker.userId === recipient
      );
    }
    return alert.grouped
      ? !recipient && alert.routing === "shared"
      : !!recipient || alert.routing !== "personal";
  } catch {
    return false;
  }
}

export async function handleAlertChannel(
  channel: string,
  message: string,
  load?: ReadAudience
) {
  if (!channel.startsWith("meeting.alert.")) {
    return;
  }
  const parts = channel.split(".");
  const sessionId = parts[2];
  const route = parts[3];

  if (!(sessionId && route)) {
    return;
  }

  const shared = route === "shared" && parts.length === 4;
  const personal = route === "user" && parts.length === 5 && parts[4];
  if (!((shared || personal) && allowedAlert(message, sessionId, parts[4]))) {
    return;
  }
  await forwardAlert(sessionId, parts[4], message, load);
}
