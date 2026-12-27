import { redisKeys } from "@larity/db/redis/keys";
import { publishLocalEvent } from "@larity/stt/local-events";
import { Redis } from "ioredis";
import { createRealtimeLogger } from "../../logger";
import {
  handleAlertChannel,
  handleBroadcastSessionChannel,
  handleProcessedChannel,
  handleSystemEventChannel,
} from "./meeting-forwarding";
import {
  handleMembershipChange,
  pauseParticipants,
  refreshParticipants,
} from "./participant-access";

const log = createRealtimeLogger("subscriber");
const pipelineTraceLog = createRealtimeLogger("pipeline-trace");

function pipelineTracePrettyLogsEnabled(): boolean {
  const raw = process.env.PIPELINE_TRACE_PRETTY_JSON;
  return raw === "true" || raw === "1";
}

let subscriber: Redis | null = null;

export function sessionChannels(sessionId: string): string[] {
  return [
    redisKeys.meetingUtterance(sessionId),
    redisKeys.meetingTopic(sessionId),
    redisKeys.meetingAlertShared(sessionId),
    `meeting.ledger.${sessionId}`,
    `meeting.pipeline.${sessionId}`,
    redisKeys.meetingProcessingComplete(sessionId),
    `meeting.speaker_identity_guessed.${sessionId}`,
    redisKeys.meetingSpeakerConfirmed(sessionId),
    `meeting.membership_changed.${sessionId}`,
    redisKeys.meetingSystemEvent(sessionId),
  ];
}

export function sessionPatterns(sessionId: string): string[] {
  return [redisKeys.meetingAlertPersonal(sessionId, "*")];
}

const subscribedSessions = new Set<string>();
const desiredSubscriptions = new Set<string>();
/** Serializes subscribe/unsubscribe per session so a fast close cannot leak. */
const subscriptionOps = new Map<string, Promise<void>>();

/**
 * Bring one session's subscription to its desired state, serialized behind
 * any in-flight op for that session. A close that arrives while the initial
 * subscribe is still awaiting Redis is queued here and unsubscribes after —
 * so a replaced/closed session can never leave a dangling subscription.
 */
function reconcileSession(sessionId: string): Promise<void> {
  const previous = subscriptionOps.get(sessionId) ?? Promise.resolve();
  const next = previous
    .then(async () => {
      const shouldSubscribe = desiredSubscriptions.has(sessionId);
      if (shouldSubscribe === subscribedSessions.has(sessionId)) {
        return;
      }
      if (!subscriber) {
        return;
      }
      if (shouldSubscribe) {
        await subscriber.subscribe(...sessionChannels(sessionId));
        try {
          await subscriber.psubscribe(...sessionPatterns(sessionId));
        } catch (error) {
          await subscriber
            .unsubscribe(...sessionChannels(sessionId))
            .catch(() => undefined);
          throw error;
        }
        subscribedSessions.add(sessionId);
        log.info({ sessionId }, "Subscribed to session channels");
      } else {
        try {
          await subscriber.unsubscribe(...sessionChannels(sessionId));
          await subscriber.punsubscribe(...sessionPatterns(sessionId));
        } finally {
          subscribedSessions.delete(sessionId);
        }
        log.info({ sessionId }, "Unsubscribed from session channels");
      }
    })
    .catch((err) => {
      log.error({ err, sessionId }, "Failed to reconcile session subscription");
    });

  subscriptionOps.set(sessionId, next);
  next.finally(() => {
    if (subscriptionOps.get(sessionId) === next) {
      subscriptionOps.delete(sessionId);
    }
  });
  return next;
}

export async function subscribeSession(sessionId: string): Promise<void> {
  // Joiners in the same room can share an outstanding subscribe. A new
  // subscription after a close must still serialize behind the unsubscribe.
  const current = subscriptionOps.get(sessionId);
  if (current && desiredSubscriptions.has(sessionId)) {
    return current;
  }
  desiredSubscriptions.add(sessionId);
  await reconcileSession(sessionId);
}

export async function unsubscribeSession(sessionId: string): Promise<void> {
  desiredSubscriptions.delete(sessionId);
  await reconcileSession(sessionId);
}

/**
 * Start the Redis subscriber to listen for meeting events.
 *
 * Meeting output streams are subscribed per session on first connection.
 * Raw input events are delivered to the local meeting runtime directly.
 */
export function startSubscriber(): Promise<void> {
  if (subscriber) {
    return Promise.resolve();
  }

  const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
  subscriber = new Redis(redisUrl);

  subscriber.on("error", (err) => {
    log.error({ err }, "Redis subscriber error");
  });

  subscriber.on("connect", () => {
    log.info("Redis subscriber connected");
  });

  subscriber.on("close", pauseParticipants);
  subscriber.on("ready", () => {
    refreshParticipants().catch((err) =>
      log.error({ err }, "Failed to recheck participants after reconnect")
    );
  });

  subscriber.on("message", (channel, message) => {
    handleMessage(channel, channel, message);
  });
  subscriber.on("pmessage", (pattern, channel, message) => {
    handleMessage(pattern, channel, message);
  });
  return Promise.resolve();
}

function handleMessage(
  pattern: string,
  channel: string,
  message: string
): void {
  const _ = pattern;

  try {
    if (channel.startsWith("meeting.membership_changed.")) {
      handleMembershipChange(channel, message).catch((err) =>
        log.error({ err }, "Failed to recheck participant")
      );
      return;
    }
    if (channel.startsWith("meeting.speaker_confirmed.")) {
      // The payload is an invalidation only. Meeting mode reads the authoritative contact.
      publishLocalEvent(channel, message).catch((err) =>
        log.error({ err, channel }, "Could not refresh confirmed speaker")
      );
      return;
    }
    if (channel.startsWith("meeting.pipeline.")) {
      handlePipelineTraceMessage(message);
      return;
    }

    if (channel.startsWith("meeting.system_event.")) {
      handleSystemEventChannel(channel, message);
      return;
    }

    if (handleProcessedChannel(channel, message)) {
      return;
    }

    if (handleBroadcastSessionChannel(channel, message)) {
      return;
    }

    if (channel.startsWith("meeting.alert.")) {
      handleAlertChannel(channel, message).catch((error) =>
        log.error({ err: error }, "Failed to forward alert")
      );
    }
  } catch (error) {
    log.error({ err: error, channel }, "Failed to handle Redis message");
  }
}

function handlePipelineTraceMessage(message: string): void {
  try {
    const data = JSON.parse(message) as {
      sessionId?: string;
      utteranceId?: string;
      terminalLine?: string;
      [key: string]: unknown;
    };
    if (
      !(typeof data.terminalLine === "string" && data.terminalLine.length > 0)
    ) {
      return;
    }
    const display = pipelineTracePrettyLogsEnabled()
      ? `${data.terminalLine}\n${JSON.stringify(data, null, 2)}`
      : data.terminalLine;
    pipelineTraceLog.info(
      {
        sessionId: data.sessionId,
        utteranceId: data.utteranceId,
      },
      display
    );
  } catch (error) {
    log.warn({ err: error }, "Invalid meeting.pipeline trace JSON");
  }
}

export interface SubscriptionClient {
  psubscribe(...patterns: string[]): Promise<unknown>;
  punsubscribe(...patterns: unknown[]): Promise<unknown>;
  subscribe(...channels: string[]): Promise<unknown>;
  unsubscribe(...channels: unknown[]): Promise<unknown>;
}

export const __test_only_setSubscriptionClient = (
  client: SubscriptionClient | null
): void => {
  subscriber = client as unknown as Redis;
};

export const __test_only_resetSubscriptions = (): void => {
  subscribedSessions.clear();
  desiredSubscriptions.clear();
  subscriptionOps.clear();
  subscriber = null;
};

export async function stopSubscriber(): Promise<void> {
  subscribedSessions.clear();
  desiredSubscriptions.clear();
  subscriptionOps.clear();
  if (subscriber) {
    await subscriber.quit();
    subscriber = null;
    log.info("Redis subscriber stopped");
  }
}
