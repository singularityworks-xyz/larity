import { personalCategory } from "@larity/contracts/alerts";
import { verifiedTeamSpeaker } from "@larity/contracts/speakers";
import { redisKeys } from "@larity/db/redis/keys";
import { sessionAlertProfile } from "@larity/stt/replay";
import { LIVE_ALERT_MODE } from "../env";

import type { Alert } from "./types";

export interface AlertPublisherConfig {
  redis: { publish(channel: string, message: string): Promise<number> };
  sessionId: string;
}

export class AlertPublisher {
  private readonly redis: AlertPublisherConfig["redis"];
  private readonly sessionId: string;

  constructor(config: AlertPublisherConfig) {
    this.redis = config.redis;
    this.sessionId = config.sessionId;
  }

  publish(alert: Alert): Promise<void> {
    if (
      personalCategory(alert.category) &&
      !verifiedTeamSpeaker(alert.speaker, alert.targetUserId)
    ) {
      return Promise.reject(new Error("Invalid private alert recipient"));
    }
    const grouped =
      LIVE_ALERT_MODE === "grouped" || alert.claimIndex !== undefined;
    return this.deliver(
      alert,
      JSON.stringify({
        ...alert,
        grouped,
        dualUrgent:
          grouped && sessionAlertProfile(this.sessionId).dualUrgent
            ? true
            : undefined,
        sessionId: this.sessionId,
        type: "alert",
      })
    );
  }
  retract(alert: Alert) {
    return this.deliver(
      alert,
      JSON.stringify({ type: "alert_retracted", id: alert.id })
    );
  }
  private async deliver(alert: Alert, payload: string) {
    if (
      personalCategory(alert.category) &&
      (alert.routing !== "personal" ||
        alert.speaker.type !== "TEAM" ||
        !(alert.speaker.confidence > 0) ||
        alert.targetUserId !== alert.speaker.userId)
    ) {
      throw new Error("Invalid private alert recipient");
    }
    const keys: string[] = [];
    if (alert.routing === "personal" || alert.routing === "both") {
      if (!alert.targetUserId) {
        throw new Error("Alert missing recipient");
      }
      keys.push(
        redisKeys.meetingAlertPersonal(this.sessionId, alert.targetUserId)
      );
    }
    if (alert.routing === "shared" || alert.routing === "both") {
      keys.push(redisKeys.meetingAlertShared(this.sessionId));
    }
    if (keys.length === 0) {
      throw new Error("Invalid alert routing");
    }

    const deliveries = await Promise.allSettled(
      keys.map((key) => this.redis.publish(key, payload))
    );
    if (
      deliveries.some(
        (result) => result.status === "rejected" || result.value < 1
      )
    ) {
      throw new Error("Alert delivery incomplete");
    }
  }
}

// Compose the publisher once. A shadow worker cannot publish through a
// side path such as a correction or a retry.
export function sessionAlertPublisher(
  mode: string,
  get: (sessionId: string) => AlertPublisher
) {
  if (mode !== "baseline" && mode !== "grouped") {
    return;
  }
  return {
    publish: (id: string, alert: Alert) => get(id).publish(alert),
    retract: (id: string, alert: Alert) => get(id).retract(alert),
  };
}

export function createAlertChannelKeys(sessionId: string): {
  shared: string;
  personal: (userId: string) => string;
} {
  return {
    shared: redisKeys.meetingAlertShared(sessionId),
    personal: (userId: string) =>
      redisKeys.meetingAlertPersonal(sessionId, userId),
  };
}
