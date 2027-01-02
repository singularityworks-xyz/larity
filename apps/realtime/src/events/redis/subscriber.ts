import { redisKeys } from "@larity/db/redis/keys";
import { publishLocalEvent } from "@larity/stt/local-events";
import { Redis } from "ioredis";
import { createRealtimeLogger } from "../../logger";
import { hasSession } from "../../sessions/session";
import type { ReadAudience } from "./alert-audience";
import {
  handleAlertChannel,
  handleBroadcastSessionChannel,
  handleProcessedChannel,
  handleSystemEventChannel,
} from "./meeting-forwarding";
import {
  failedSubscription,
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
let generation = 0;
let offline = false;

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

const subscribedSessions = new Map<string, symbol>();
const desiredSubscriptions = new Set<string>();
/** Serializes subscribe/unsubscribe per session so a fast close cannot leak. */
const subscriptionOps = new Map<string, Promise<void>>();

export function sessionSubscribed(id: string) {
  return (
    !!subscriber &&
    !offline &&
    desiredSubscriptions.has(id) &&
    subscribedSessions.has(id)
  );
}

function acknowledged(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error("Redis did not acknowledge subscription");
  }
}

async function reconcile(id: string, attempt: number) {
  const client = subscriber;
  if (!client || offline || attempt !== generation) {
    return;
  }
  const subscribe = desiredSubscriptions.has(id);
  if (subscribe === subscribedSessions.has(id)) {
    return;
  }
  const unsubscribe = () =>
    Promise.all([
      client.unsubscribe(...sessionChannels(id)),
      client.punsubscribe(...sessionPatterns(id)),
    ]);
  if (!subscribe) {
    subscribedSessions.delete(id);
    await unsubscribe();
    return;
  }
  try {
    acknowledged(await client.subscribe(...sessionChannels(id)));
    if (attempt !== generation) {
      return;
    }
    acknowledged(await client.psubscribe(...sessionPatterns(id)));
    if (attempt === generation) {
      subscribedSessions.set(id, Symbol("subscription"));
    }
  } catch (error) {
    if (attempt === generation) {
      await unsubscribe().catch(() => undefined);
    }
    throw error;
  }
}

function reconcileSession(sessionId: string) {
  const previous = subscriptionOps.get(sessionId) ?? Promise.resolve();
  const attempt = generation;
  const next = previous
    .then(() => reconcile(sessionId, attempt))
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

export async function subscribeSession(sessionId: string) {
  if (!subscriber || offline) {
    throw new Error("Redis subscriber unavailable");
  }
  const attempt = generation;
  const current =
    desiredSubscriptions.has(sessionId) && subscriptionOps.get(sessionId);
  desiredSubscriptions.add(sessionId);
  await (current || reconcileSession(sessionId));
  if (attempt !== generation || !sessionSubscribed(sessionId)) {
    throw new Error("Session subscription not confirmed");
  }
}

export async function unsubscribeSession(sessionId: string): Promise<void> {
  desiredSubscriptions.delete(sessionId);
  await reconcileSession(sessionId);
}

// Establish the listener before upgrade. Clean up a client which abandons
// the HTTP request before its WebSocket is registered.
export async function ensureSessionSubscription(
  id: string,
  timeoutMs = 1000,
  idleMs = 6000
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempt = generation;
  const release = () => {
    if (attempt === generation && !hasSession(id)) {
      unsubscribeSession(id).catch((err) =>
        log.error({ err }, "Subscription cleanup failed")
      );
    }
  };
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("Subscription timed out")),
        timeoutMs
      );
    });
    await Promise.race([subscribeSession(id), timeout]);
    if (attempt !== generation || !sessionSubscribed(id)) {
      return false;
    }
    if (!hasSession(id)) {
      const ticket = Symbol("upgrade");
      subscribedSessions.set(id, ticket);
      setTimeout(() => {
        if (subscribedSessions.get(id) === ticket) {
          release();
        }
      }, idleMs).unref();
    }
    return true;
  } catch {
    release();
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function transportLost() {
  generation++;
  offline = true;
  // Some commands may have reached Redis without returning their ACK.
  // Reconcile them as well as confirmed rooms on the next connection.
  for (const id of subscriptionOps.keys()) {
    subscribedSessions.set(id, Symbol("subscription"));
  }
  subscriptionOps.clear();
  pauseParticipants();
}

async function transportReady(load?: ReadAudience) {
  if (!offline) {
    return;
  }
  offline = false;
  const attempt = generation;
  const rooms = new Set([
    ...desiredSubscriptions,
    ...subscribedSessions.keys(),
  ]);
  await Promise.all(
    Array.from(rooms, async (id) => {
      if (!desiredSubscriptions.has(id)) {
        await reconcileSession(id);
        return;
      }
      subscribedSessions.delete(id);
      const ready = await ensureSessionSubscription(id);
      if (attempt !== generation || !desiredSubscriptions.has(id)) {
        return;
      }
      if (ready) {
        await refreshParticipants(load, [id]);
      } else {
        failedSubscription(id);
      }
    })
  );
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
  const source = new Redis(redisUrl);
  subscriber = source;

  subscriber.on("error", (err) => {
    log.error({ err }, "Redis subscriber error");
  });

  subscriber.on("connect", () => {
    log.info("Redis subscriber connected");
  });

  subscriber.on("close", () => {
    if (subscriber === source) {
      transportLost();
    }
  });
  subscriber.on("ready", () => {
    if (source !== subscriber) {
      return;
    }
    transportReady().catch((err) =>
      log.error({ err }, "Failed to recheck participants after reconnect")
    );
  });

  subscriber.on("message", (channel, message) => {
    if (source === subscriber && !offline) {
      handleMessage(channel, channel, message);
    }
  });
  subscriber.on("pmessage", (pattern, channel, message) => {
    if (source === subscriber && !offline) {
      handleMessage(pattern, channel, message);
    }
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

export const __test_only_subscriptionEvents = {
  lost: transportLost,
  ready: transportReady,
};

export const __test_only_resetSubscriptions = (): void => {
  generation++;
  offline = false;
  subscribedSessions.clear();
  desiredSubscriptions.clear();
  subscriptionOps.clear();
  subscriber = null;
};

export async function stopSubscriber(): Promise<void> {
  generation++;
  offline = false;
  subscribedSessions.clear();
  desiredSubscriptions.clear();
  subscriptionOps.clear();
  if (subscriber) {
    const current = subscriber;
    subscriber = null;
    await current.quit();
    log.info("Redis subscriber stopped");
  }
}
