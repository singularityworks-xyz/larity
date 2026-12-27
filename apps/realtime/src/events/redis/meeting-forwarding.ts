import { alertPriority, personalCategory } from "@larity/contracts/alerts";
import { speakerRoleChange } from "@larity/contracts/speakers";
import { broadcast } from "../../sessions/session";
import {
  deliverGrouped,
  forwardAlert,
  invalidateSpeakerGrants,
  type ReadAudience,
} from "./alert-audience";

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
  if (channel.startsWith("meeting.speaker.")) {
    try {
      const update = speakerRoleChange.safeParse(JSON.parse(message));
      if (
        update.success &&
        channel === `meeting.speaker.${update.data.sessionId}`
      ) {
        invalidateSpeakerGrants(update.data.sessionId, update.data.speakers);
        broadcast(update.data.sessionId, message);
      }
    } catch {
      return true;
    }
    return true;
  }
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

function validCategory(category: unknown) {
  return typeof category === "string" && Object.hasOwn(alertPriority, category);
}

function verifiedSpeaker(speaker: unknown, recipient: string) {
  if (!speaker || typeof speaker !== "object") {
    return false;
  }
  const { type, confidence, userId } = speaker as Record<string, unknown>;
  return (
    type === "TEAM" &&
    typeof confidence === "number" &&
    confidence > 0 &&
    userId === recipient
  );
}

function allowedAlert(
  alert: Record<string, unknown>,
  sessionId: string,
  recipient?: string,
  grouped = false
) {
  if (!alert || typeof alert.id !== "string" || !alert.id) {
    return false;
  }
  if (alert.type === "alert_retracted") {
    return Object.keys(alert).every((k) => k === "type" || k === "id");
  }
  if (alert.type !== "alert") {
    return false;
  }
  const strict = alert.grouped || grouped;
  if (
    (strict || alert.sessionId !== undefined) &&
    alert.sessionId !== sessionId
  ) {
    return false;
  }
  const category = alert.category ?? alert.alertType;
  if (alert.alertType !== undefined && alert.alertType !== category) {
    return false;
  }
  if (strict && !validCategory(category)) {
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
      verifiedSpeaker(alert.speaker, recipient)
    );
  }
  return strict
    ? !recipient && alert.routing === "shared"
    : !!recipient || alert.routing !== "personal";
}

function validatedRoute(channel: string, message: string, grouped = false) {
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
  if (!(shared || personal)) {
    return;
  }
  try {
    const alert = JSON.parse(message);
    if (allowedAlert(alert, sessionId, parts[4], grouped)) {
      const recipient = parts[4];
      // Withdrawing an existing personal card still targets its original
      // recipient. Only new content depends on the current voice assignment.
      const source =
        recipient && alert.type === "alert" ? alert.speaker : undefined;
      return { sessionId, recipient, alert, source };
    }
  } catch {
    return;
  }
}

export async function handleAlertChannel(
  channel: string,
  message: string,
  load?: ReadAudience
) {
  const route = validatedRoute(channel, message);
  if (route) {
    await forwardAlert(
      route.sessionId,
      route.recipient,
      message,
      load,
      route.source
    );
  }
}

export async function publishGroupedAlert(
  channel: string,
  message: string,
  load?: ReadAudience,
  timeoutMs?: number
) {
  const route = validatedRoute(channel, message, true);
  if (!route) {
    throw new Error("Invalid grouped alert route");
  }
  return await deliverGrouped(
    route.sessionId,
    route.recipient,
    route.alert,
    load,
    timeoutMs,
    route.source
  );
}
