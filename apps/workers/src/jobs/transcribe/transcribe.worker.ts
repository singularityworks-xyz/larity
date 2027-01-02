import { prisma } from "@larity/db/client";
import { getRedisClient } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { prepareTranscriptReview } from "@larity/db/transcript-review";
import {
  clientPersonaQueue,
  summaryQueue,
  type TranscribeJobData,
} from "@larity/jobs";
import {
  enqueueTranscriptionSummary,
  TRANSCRIBE_QUEUE,
} from "@larity/jobs/meeting-handoffs";
import type { BatchTranscriptionResult } from "@larity/stt";
import type { Job } from "bullmq";
import type { Redis } from "ioredis";
import {
  type BatchUtteranceSegment,
  processOfflineCorrelation,
  type SessionSpeakerStatePayload,
  type Utterance,
} from "meeting-mode";
import type { createWorkerLogger } from "../../logger";
import { setJobStatus } from "../../runtime/job-status";
import { BaseWorker } from "../../runtime/worker";
import { fetchAndTranscribeAudio } from "./audio-source";

type WorkerLogger = ReturnType<typeof createWorkerLogger>;

interface NormalizedUtterance {
  channel: number;
  duration: number; // in seconds
  id: string;
  speaker: string;
  text: string;
  timestamp: number; // in seconds
  type?: "TEAM" | "EXTERNAL";
}

const WHITESPACE_REGEX = /\s+/;

const wordBoundary = /\s+/;
const MAX_TIME_WINDOW_NANOS = 1_000_000_000_000;

async function fetchTranscriptState(
  redis: Redis,
  meetingId: string,
  sessionId: string,
  log: WorkerLogger
): Promise<{
  liveUtterances: Utterance[];
  sessionState: SessionSpeakerStatePayload;
}> {
  const turns = await prisma.canonicalTurn.findMany({
    where: { meetingId, runtime: { sessionId } },
    orderBy: [{ turnId: "asc" }, { revision: "desc" }],
    distinct: ["turnId"],
  });
  const liveUtterances = turns
    .map((turn): Utterance => {
      const { speechTimestamp, ...speaker } =
        turn.speaker as unknown as Utterance["speaker"] & {
          speechTimestamp: number;
        };
      return {
        utteranceId: turn.turnId,
        revision: turn.revision,
        sessionId,
        channel: turn.channel,
        startOffset: Number(turn.offsetSamples) / 16_000,
        duration: turn.lengthSamples / 16_000,
        text: turn.text,
        timestamp: speechTimestamp,
        speaker,
        wordCount: turn.text.split(wordBoundary).length,
        mergedCount: 1,
        confidenceScore: 0,
      };
    })
    .sort((a, b) => a.startOffset - b.startOffset);

  const stateKey = redisKeys.meetingSessionState(sessionId);
  const sessionStateJson = await redis.get(stateKey);
  let sessionState: SessionSpeakerStatePayload = {
    vadHistory: [],
    speakerMappings: {},
    teamMembers: [],
  };
  if (sessionStateJson) {
    try {
      sessionState = JSON.parse(sessionStateJson) as SessionSpeakerStatePayload;
    } catch {
      log.warn("Invalid session state JSON in Redis");
    }
  }

  return { liveUtterances, sessionState };
}

function buildBatchSegments(
  ch0Result: BatchTranscriptionResult | null,
  ch1Result: BatchTranscriptionResult | null,
  sessionId: string,
  hostName: string
): BatchUtteranceSegment[] {
  const batchSegments: BatchUtteranceSegment[] = [];

  if (ch0Result?.utterances) {
    for (const u of ch0Result.utterances) {
      batchSegments.push({
        id: `${sessionId}:ch0:${u.start}-${u.end}`,
        text: u.text,
        timestamp: u.start,
        duration: u.end - u.start,
        channel: 0,
        speaker: hostName,
      });
    }
  }

  if (ch1Result?.utterances) {
    for (const u of ch1Result.utterances) {
      batchSegments.push({
        id: `${sessionId}:ch1:${u.start}-${u.end}`,
        text: u.text,
        timestamp: u.start,
        duration: u.end - u.start,
        channel: 1,
        speaker: `Speaker ${u.speaker}`,
      });
    }
  }

  batchSegments.sort((a, b) => a.timestamp - b.timestamp);
  return batchSegments;
}

export class TranscribeWorker extends BaseWorker<
  TranscribeJobData,
  { success: boolean }
> {
  constructor() {
    super(TRANSCRIBE_QUEUE);
  }

  protected async process(
    job: Job<TranscribeJobData, { success: boolean }>
  ): Promise<{ success: boolean }> {
    const { sessionId, orgId, meetingId } = job.data;

    this.log.info(
      { jobId: job.id, sessionId, meetingId },
      "TranscribeWorker started processing"
    );

    const redis = getRedisClient();
    if (!redis) {
      throw new Error("Redis client is not available");
    }

    await setJobStatus(sessionId, "transcribe", "processing");

    try {
      const result = await fetchAndTranscribeAudio(job.data);
      if (!result) {
        const meeting = await prisma.meeting.findUnique({
          where: { id: meetingId, client: { orgId } },
          select: { speakerMappings: true },
        });
        await this.enqueuePersonas(meetingId, meeting?.speakerMappings);
        await setJobStatus(sessionId, "transcribe", "done");
        return { success: true };
      }
      const { ch0Result, ch1Result, revision } = result;

      const { liveUtterances, sessionState } = await fetchTranscriptState(
        redis,
        meetingId,
        sessionId,
        this.log
      );

      const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        include: {
          client: true,
          participants: {
            where: { role: "HOST" },
            include: { user: true },
          },
        },
      });

      if (meeting?.speakerMappings) {
        Object.assign(sessionState.speakerMappings, meeting.speakerMappings);
      }

      const clientName = meeting?.client?.name;
      const hostName =
        meeting?.participants?.[0]?.user?.name ||
        meeting?.participants?.[0]?.externalName ||
        "Host";

      let connectionStartTime = meeting?.startedAt
        ? meeting.startedAt.getTime()
        : Date.now();
      if (liveUtterances.length > 0) {
        for (const lu of liveUtterances) {
          if (lu.timestamp && typeof lu.startOffset === "number") {
            const luTime =
              lu.timestamp > MAX_TIME_WINDOW_NANOS
                ? lu.timestamp
                : lu.timestamp * 1000;
            connectionStartTime = luTime - lu.startOffset * 1000;
            break;
          }
        }
      }

      const batchSegments = buildBatchSegments(
        ch0Result,
        ch1Result,
        sessionId,
        hostName
      );

      const refinedSegments = processOfflineCorrelation({
        batchSegments,
        sessionState,
        liveUtterances,
        connectionStartTime,
        hostName,
        clientName,
      });

      const mergedUtterances: NormalizedUtterance[] = refinedSegments.map(
        (seg) => ({
          id: seg.id,
          speaker: seg.speaker,
          text: seg.text,
          timestamp: seg.timestamp,
          duration: seg.duration,
          channel: seg.channel,
          type: seg.speakerType,
        })
      );

      await this.saveTranscriptToPostgres(
        meetingId,
        mergedUtterances,
        revision
      );

      this.log.info({ meetingId }, "Chaining summary extraction job");
      await enqueueTranscriptionSummary(summaryQueue, {
        revision,
        sessionId,
        orgId,
        meetingId,
      });

      await this.enqueuePersonas(meetingId, meeting?.speakerMappings);
      await setJobStatus(sessionId, "transcribe", "done");
      return { success: true };
    } catch (error) {
      this.log.error({ err: error }, "TranscribeWorker failed");
      await setJobStatus(sessionId, "transcribe", "failed");
      throw error;
    }
  }

  private async enqueuePersonas(meetingId: string, speakerMappings: unknown) {
    if (speakerMappings) {
      const mappings = speakerMappings as Record<string, string>;
      const uniqueMemberIds = Array.from(new Set(Object.values(mappings)));
      for (const memberId of uniqueMemberIds) {
        this.log.info(
          { meetingId, clientMemberId: memberId },
          "Chaining client persona extraction job"
        );
        await clientPersonaQueue.add(
          "client.personaExtraction",
          {
            meetingId,
            clientMemberId: memberId,
          },
          {
            jobId: `client.personaExtraction-${meetingId}-${memberId}`,
          }
        );
      }
    }
  }
  private async saveTranscriptToPostgres(
    meetingId: string,
    mergedUtterances: NormalizedUtterance[],
    revision: number
  ): Promise<void> {
    const durationSec =
      mergedUtterances.length > 0
        ? Math.max(...mergedUtterances.map((u) => u.timestamp + u.duration))
        : 0;

    const totalWords = mergedUtterances.reduce((acc, u) => {
      const wordsCount = u.text
        .trim()
        .split(WHITESPACE_REGEX)
        .filter((w) => w.length > 0).length;
      return acc + wordsCount;
    }, 0);

    this.log.info(
      { meetingId, durationSec, wordCount: totalWords },
      "Saving refined transcript to Postgres"
    );

    await prisma.$transaction(
      async (tx) => {
        await tx.meetingRuntime.update({
          where: {
            meetingId,
            revision,
            state: { in: ["SEALED", "PROCESSING", "PARTIAL"] },
          },
          data: { state: "PROCESSING" },
        });
        const transcript = await tx.transcript.upsert({
          where: { meetingId },
          create: {
            meetingId,
            content: JSON.stringify(mergedUtterances),
            format: "NORMALIZED",
            duration: Math.round(durationSec),
            wordCount: totalWords,
          },
          update: {},
          select: { id: true },
        });
        await prepareTranscriptReview(tx, transcript.id);
        await tx.meetingStage.updateMany({
          where: {
            meetingId,
            revision,
            stage: { in: ["TRANSCRIBE_MIC", "TRANSCRIBE_SYSTEM"] },
          },
          data: { finishedAt: new Date() },
        });
        const key = { meetingId, revision, stage: "SUMMARY" as const };
        await tx.meetingStage.upsert({
          where: { meetingId_revision_stage: key },
          create: { ...key, dispatch: { create: {} } },
          update: {},
        });
      },
      { timeout: 30_000 }
    );
  }
}
