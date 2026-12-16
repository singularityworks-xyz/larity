import { redis } from "@larity/db/redis";
import type { SessionEndEvent, SessionStartEvent } from "@larity/stt";
import { publishLocalEvent } from "@larity/stt/local-events";
import { createRealtimeLogger } from "../../logger";
import type {
  ParticipantJoinEvent,
  ParticipantLeaveEvent,
  VadSignal,
} from "../../transport/types";
import {
  PARTICIPANT_JOIN,
  PARTICIPANT_LEAVE,
  participantRoleChangeChannel,
  SESSION_END,
  SESSION_START,
  vadChannel,
} from "./channels";

const log = createRealtimeLogger("publisher");

const VAD_HISTORY_TTL_SECONDS = 2 * 60 * 60;

export interface VadRedisMulti {
  exec(): Promise<unknown>;
  rpush(key: string, message: string): VadRedisMulti;
}

export interface VadRedisClient {
  expire(key: string, seconds: number): Promise<unknown>;
  multi(): VadRedisMulti;
}

export async function publishVadSignal(
  payload: VadSignal,
  client?: VadRedisClient | null
): Promise<void> {
  const channel = vadChannel(payload.sessionId);
  const vadHistoryKey = `meeting.vad.${payload.sessionId}`;
  const redisClient = client ?? redis;
  try {
    const message = JSON.stringify(payload);
    await publishLocalEvent(channel, message);
    const results = (await redisClient
      .multi()
      .rpush(vadHistoryKey, message)
      .exec()) as [unknown, number][] | undefined;
    if (results?.[0]?.[1] === 1) {
      await redisClient.expire(vadHistoryKey, VAD_HISTORY_TTL_SECONDS);
    }
  } catch (error) {
    log.error(
      { err: error, sessionId: payload.sessionId, userId: payload.userId },
      "Failed to publish VAD signal"
    );
  }
}

export async function publishSessionStart(
  event: SessionStartEvent
): Promise<void> {
  try {
    await publishLocalEvent(SESSION_START, JSON.stringify(event));
  } catch (error) {
    log.error(
      { err: error, sessionId: event.sessionId },
      "Failed to publish session start"
    );
  }
}

export async function publishSessionEnd(event: SessionEndEvent): Promise<void> {
  try {
    await publishLocalEvent(SESSION_END, JSON.stringify(event));
  } catch (error) {
    log.error(
      { err: error, sessionId: event.sessionId },
      "Failed to publish session end"
    );
  }
}

export async function publishParticipantJoin(
  event: ParticipantJoinEvent
): Promise<void> {
  try {
    await publishLocalEvent(PARTICIPANT_JOIN, JSON.stringify(event));
  } catch (error) {
    log.error(
      { err: error, sessionId: event.sessionId },
      "Failed to publish participant join"
    );
  }
}

export async function publishParticipantLeave(
  event: ParticipantLeaveEvent
): Promise<void> {
  try {
    await publishLocalEvent(PARTICIPANT_LEAVE, JSON.stringify(event));
  } catch (error) {
    log.error(
      { err: error, sessionId: event.sessionId },
      "Failed to publish participant leave"
    );
  }
}

export async function publishParticipantRoleChange(
  sessionId: string,
  event: { speakerId: string; role: "TEAM" | "EXTERNAL" }
): Promise<void> {
  try {
    const channel = participantRoleChangeChannel(sessionId);
    await publishLocalEvent(channel, JSON.stringify(event));
  } catch (error) {
    log.error(
      { err: error, sessionId },
      "Failed to publish participant role change"
    );
  }
}
