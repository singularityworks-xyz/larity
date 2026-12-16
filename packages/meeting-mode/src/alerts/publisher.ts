import { redisKeys } from "@larity/db/redis/keys";
import type { Redis } from "ioredis";

import type { Alert } from "./types";

export interface AlertPublisherConfig {
  redis: Redis;
  sessionId: string;
}

export class AlertPublisher {
  private readonly redis: Redis;
  private readonly sessionId: string;

  constructor(config: AlertPublisherConfig) {
    this.redis = config.redis;
    this.sessionId = config.sessionId;
  }

  async publish(alert: Alert): Promise<void> {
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
    const payload = JSON.stringify({ ...alert, type: "alert" });
    const deliveries = await Promise.all(
      keys.map((key) => this.redis.publish(key, payload))
    );
    if (deliveries.some((count) => count < 1)) {
      throw new Error("No realtime subscriber for alert");
    }
  }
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
