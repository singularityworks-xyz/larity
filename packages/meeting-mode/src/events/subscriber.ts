import { prisma } from "@larity/db/client";
import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { TTL } from "@larity/db/redis/ttl";
import type { SessionEndEvent, SttResult } from "@larity/stt";
import { subscribeLocalEvents } from "@larity/stt/local-events";
import type Redis from "ioredis";
import type { MeetingPipelineEngine } from "../analysis/engine";
import type { CommitmentManager } from "../commitment/manager";
import type { ConstraintManager } from "../constraint/manager";
import { SPECULATIVE_ENABLED } from "../env";
import { createMeetingModeLogger } from "../logger";
import type { SpeakerIdentifier } from "../transcript/speakers/identifier";
import type { SpeakerManager } from "../transcript/speakers/manager";
import type { SpeakerMapping, VadSignal } from "../transcript/speakers/types";
import type { UtteranceFinalizer } from "../transcript/utterances/finalizer";
import {
  extractSessionId,
  isFinalSttChannel,
  isPartialSttChannel,
  PARTICIPANT_JOIN,
  SESSION_END,
} from "./channels";

const log = createMeetingModeLogger("subscriber");

let unsubscribeLocal: (() => void) | null = null;
let finalizerRef: UtteranceFinalizer | null = null;
let speakerManagerRef: SpeakerManager | null = null;
let commitmentManagerRef: CommitmentManager | null = null;
let constraintManagerRef: ConstraintManager | null = null;
let pipelineEngineRef: MeetingPipelineEngine | null = null;
let _redisClientRef: Redis | null = null;

async function loadIdentifierFromDb(
  client: Redis,
  sessionId: string,
  identifier: SpeakerIdentifier
): Promise<void> {
  const meetingId = await client.hget(
    redisKeys.meetingSession(sessionId),
    "meetingId"
  );
  if (!meetingId) {
    return;
  }
  const meeting = await prisma.meeting.findUnique({
    where: { id: meetingId },
    select: { speakerMappings: true },
  });
  if (meeting?.speakerMappings) {
    const mappingsObj = meeting.speakerMappings as unknown as Record<
      string,
      SpeakerMapping
    >;
    const map = new Map<number, SpeakerMapping>();
    for (const [idxStr, mapping] of Object.entries(mappingsObj)) {
      map.set(Number(idxStr), mapping);
    }
    identifier.hydrate(map);
    log.info(
      { sessionId, meetingId, count: map.size },
      "Hydrated SpeakerIdentifier from DB"
    );
  }
}

async function getHydratedIdentifier(
  sessionId: string
): Promise<SpeakerIdentifier | null> {
  if (!speakerManagerRef) {
    return null;
  }
  const existing = speakerManagerRef.getIdentifierIfExists(sessionId);
  if (existing) {
    return existing;
  }

  const identifier = speakerManagerRef.getIdentifier(sessionId);
  try {
    const client = _redisClientRef ?? redis;
    if (client) {
      const stateKey = redisKeys.meetingSessionState(sessionId);
      const rawState = await client.get(stateKey);
      if (rawState) {
        const stateObj = JSON.parse(rawState) as Record<string, SpeakerMapping>;
        const map = new Map<number, SpeakerMapping>();
        for (const [idxStr, mapping] of Object.entries(stateObj)) {
          map.set(Number(idxStr), mapping);
        }
        identifier.hydrate(map);
        log.info(
          { sessionId, count: map.size },
          "Hydrated SpeakerIdentifier from Redis session state"
        );
        return identifier;
      }

      await loadIdentifierFromDb(client, sessionId, identifier);
    }
  } catch (err) {
    log.error(
      { err, sessionId },
      "Failed to hydrate SpeakerIdentifier from DB"
    );
  }
  return identifier;
}

export function dispatchSpeculativePartial(
  result: SttResult,
  identifier: SpeakerIdentifier,
  pipelineEngine: MeetingPipelineEngine | null,
  enabled: boolean = SPECULATIVE_ENABLED
): boolean {
  if (!(enabled && pipelineEngine)) {
    return false;
  }
  const text = result.transcript?.trim();
  if (!text) {
    return false;
  }
  const speechTimestamp = Number(result.speechTimestamp);
  const speechTs = Number.isFinite(speechTimestamp) ? speechTimestamp : 0;
  const speaker = identifier.identifySpeaker(result.diarizationIndex, speechTs);
  pipelineEngine
    .evaluatePartial({
      confidence: result.confidence,
      sessionId: result.sessionId,
      speaker,
      text,
      timestamp: speechTs,
    })
    .catch((error) => {
      log.warn(
        { err: error, sessionId: result.sessionId },
        "Speculative partial evaluation failed"
      );
    });
  return true;
}

async function handleSttResult(
  channel: string,
  message: string,
  isPartial = false
): Promise<void> {
  try {
    const result = JSON.parse(message) as SttResult;

    if (!(finalizerRef && speakerManagerRef)) {
      log.error("No finalizer or speaker manager registered!");
      return;
    }

    const identifier = await getHydratedIdentifier(result.sessionId);
    if (!identifier) {
      return;
    }
    finalizerRef.registerSpeakerIdentifier(result.sessionId, identifier);
    if (isPartial || !result.isFinal) {
      const speechTimestamp = Number(result.speechTimestamp);
      const safeTs = Number.isFinite(speechTimestamp) ? speechTimestamp : 0;
      identifier.processSttPartial(result.diarizationIndex, safeTs);
    }
    if (isPartial) {
      dispatchSpeculativePartial(result, identifier, pipelineEngineRef);
    }

    await finalizerRef.process(result);
  } catch (error) {
    log.error({ err: error, channel }, "Error handling STT result");
  }
}

export function closingCommitments(sessionId: string) {
  return commitmentManagerRef?.getAll(sessionId) ?? [];
}

export function closingRevisions(sessionId: string) {
  return commitmentManagerRef?.getRevisions(sessionId) ?? [];
}

export function releaseCommitments(sessionId: string) {
  commitmentManagerRef?.release(sessionId);
}

async function handleSessionEnd(message: string): Promise<void> {
  try {
    const event = JSON.parse(message) as SessionEndEvent;

    if (!finalizerRef) {
      log.error("No finalizer registered!");
      return;
    }

    const [transcript] = await Promise.allSettled([
      finalizerRef.closeSession(event.sessionId, async () => {
        await pipelineEngineRef?.drain(event.sessionId);
      }),
    ]);

    if (speakerManagerRef) {
      try {
        const identifier = await getHydratedIdentifier(event.sessionId);
        if (identifier) {
          const sessionState = identifier.exportSessionState();
          const stateKey = redisKeys.meetingSessionState(event.sessionId);
          const client = _redisClientRef ?? redis;
          if (client && typeof client.set === "function") {
            await client.set(
              stateKey,
              JSON.stringify(sessionState),
              "EX",
              TTL.SESSION_STATE
            );
            log.info(
              { sessionId: event.sessionId },
              "Exported and saved session speaker state to Redis"
            );
          }
        }
      } catch (err) {
        log.error(
          { err, sessionId: event.sessionId },
          "Failed to export session speaker state to Redis"
        );
      }
      speakerManagerRef.removeSession(event.sessionId);
    }

    pipelineEngineRef?.closeSession(event.sessionId);

    const closeResults = await Promise.allSettled(
      [
        constraintManagerRef?.closeSessionAwaitSnapshots(event.sessionId),
      ].filter(Boolean) as Promise<void>[]
    );

    if (transcript.status === "rejected") {
      throw transcript.reason;
    }
    for (const result of closeResults) {
      if (result.status === "rejected") {
        log.error(
          { err: result.reason },
          "Ledger close failed during session end"
        );
      }
    }
  } catch (error) {
    log.error({ err: error }, "Error handling session end");
    throw error;
  }
}

async function handleParticipantJoin(message: string): Promise<void> {
  try {
    const event = JSON.parse(message) as {
      sessionId: string;
      userId: string;
      name?: string;
      role?: "host" | "participant";
    };
    if (speakerManagerRef) {
      await getHydratedIdentifier(event.sessionId);
      const name = event.name || event.userId;
      speakerManagerRef.registerTeamMember(
        event.sessionId,
        event.userId,
        name,
        event.role
      );
    }
    pipelineEngineRef?.refreshSessionMembers(event.sessionId);
  } catch (error) {
    log.error({ err: error }, "Error handling participant join");
  }
}

async function handleVadSignal(message: string): Promise<void> {
  if (!(speakerManagerRef && finalizerRef)) {
    return;
  }

  try {
    const signal = JSON.parse(message) as VadSignal;
    const identifier = await getHydratedIdentifier(signal.sessionId);
    if (!identifier) {
      return;
    }

    speakerManagerRef.handleVadSignal(signal);
    const ringBuffer = finalizerRef.getRingBuffer(signal.sessionId);

    if (ringBuffer) {
      const recentTs = Date.now() - 2000;
      const pendingUtterances = ringBuffer
        .getAll()
        .filter((u) => u.speaker.type === "EXTERNAL" && u.timestamp >= recentTs)
        .map((u) => ({
          diarizationIndex: u.speaker.diarizationIndices[0] ?? 0,
          timestamp: u.timestamp,
        }));

      if (pendingUtterances.length > 0) {
        const newlyIdentified =
          identifier.tryLateIdentification(pendingUtterances);

        for (const { diarizationIndex, speaker } of newlyIdentified) {
          await finalizerRef.processRetroactiveIdentification(
            signal.sessionId,
            diarizationIndex,
            speaker
          );
        }
      }
    }
  } catch (error) {
    log.error({ err: error }, "Error handling VAD signal");
  }
}

async function handleParticipantRoleChange(
  channel: string,
  message: string
): Promise<void> {
  if (!speakerManagerRef) {
    return;
  }

  try {
    const sessionId = extractSessionId(channel);
    if (!sessionId) {
      log.error({ channel }, "Could not extract sessionId from channel");
      return;
    }

    const event = JSON.parse(message) as {
      speakerId: string;
      role: "TEAM" | "EXTERNAL";
    };

    const identifier = await getHydratedIdentifier(sessionId);
    if (identifier) {
      identifier.changeParticipantRole(event.speakerId, event.role);

      const mapping = identifier.getSpeakerMappingBySpeakerId(event.speakerId);
      if (mapping && finalizerRef) {
        await finalizerRef.processRetroactiveRoleChange(
          sessionId,
          event.speakerId,
          mapping.speaker
        );
      }

      try {
        const client = _redisClientRef ?? redis;
        if (client) {
          const meetingId = await client.hget(
            redisKeys.meetingSession(sessionId),
            "meetingId"
          );
          if (meetingId) {
            const exportState = identifier.exportSessionState();
            await prisma.meeting.update({
              where: { id: meetingId },
              data: {
                // biome-ignore lint/suspicious/noExplicitAny: JSON type mapping
                speakerMappings: exportState.speakerMappings as any,
              },
            });
            log.info(
              { meetingId, sessionId },
              "Persisted speakerMappings to DB"
            );
          }
        }
      } catch (dbErr) {
        log.error(
          { err: dbErr, sessionId },
          "Failed to persist speakerMappings to DB"
        );
      }
    }
  } catch (error) {
    log.error(
      { err: error, channel },
      "Error handling participant role change"
    );
  }
}

export function startSubscriber(
  finalizer: UtteranceFinalizer,
  speakerManager: SpeakerManager,
  redisClient: Redis,
  commitmentManager?: CommitmentManager,
  constraintManager?: ConstraintManager,
  pipelineEngine?: MeetingPipelineEngine
): void {
  finalizerRef = finalizer;
  speakerManagerRef = speakerManager;
  commitmentManagerRef = commitmentManager ?? null;
  constraintManagerRef = constraintManager ?? null;
  pipelineEngineRef = pipelineEngine ?? null;
  _redisClientRef = redisClient;

  unsubscribeLocal = subscribeLocalEvents(async (channel, message) => {
    if (channel === SESSION_END) {
      await handleSessionEnd(message);
    } else if (channel === PARTICIPANT_JOIN) {
      await handleParticipantJoin(message);
    } else if (isPartialSttChannel(channel)) {
      await handleSttResult(channel, message, true);
    } else if (isFinalSttChannel(channel)) {
      await handleSttResult(channel, message);
    } else if (channel.startsWith("realtime.vad.")) {
      await handleVadSignal(message);
    } else if (channel.startsWith("meeting.role.")) {
      await handleParticipantRoleChange(channel, message);
    }
  });
}

export function stopSubscriber(): void {
  unsubscribeLocal?.();
  unsubscribeLocal = null;
  finalizerRef = null;
  speakerManagerRef = null;
  commitmentManagerRef = null;
  constraintManagerRef = null;
  pipelineEngineRef = null;
  _redisClientRef = null;
}
