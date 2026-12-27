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

export function publishVadSignal(payload: VadSignal): Promise<void> {
  return publishLocalEvent(
    vadChannel(payload.sessionId),
    JSON.stringify(payload)
  );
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
  await publishLocalEvent(SESSION_END, JSON.stringify(event));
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
  event: {
    actorId: string;
    orgId: string;
    speakerId: string;
    role: "TEAM" | "EXTERNAL";
  }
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
