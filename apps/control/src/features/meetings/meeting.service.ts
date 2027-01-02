import { importTranscriptRuntime } from "@larity/db/meeting-runtime";
import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import {
  enqueueTranscriptionSummary,
  summaryJobId,
} from "@larity/jobs/meeting-handoffs";
import { applyPagination } from "../../lib/pagination";
import { prisma } from "../../lib/prisma";
import type {
  CreateMeetingInput,
  MeetingExtractionInput,
  MeetingQueryInput,
  UpdateMeetingInput,
} from "./meeting.validator";

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ForbiddenError";
  }
}

function hasValidTranscript(
  transcript: { content?: string; wordCount: number | null } | null | undefined
): boolean {
  if (!transcript) {
    return false;
  }
  if (transcript.wordCount !== null && transcript.wordCount !== undefined) {
    return transcript.wordCount > 0;
  }
  try {
    const utterances = JSON.parse(transcript.content ?? "");
    return Array.isArray(utterances) && utterances.length > 0;
  } catch {
    return false;
  }
}

export const MeetingService = {
  create(data: CreateMeetingInput) {
    return prisma.meeting.create({
      data,
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  findHeader(id: string, orgId: string) {
    return prisma.meeting.findFirst({
      where: { id, client: { orgId } },
      select: {
        id: true,
        title: true,
        clientId: true,
        description: true,
        status: true,
        scheduledAt: true,
        createdAt: true,
        client: { select: { id: true, name: true, slug: true } },
        participants: {
          select: {
            id: true,
            role: true,
            externalName: true,
            externalEmail: true,
            user: { select: { id: true, name: true, email: true } },
          },
        },
      },
    });
  },

  findById(id: string) {
    return prisma.meeting.findUnique({
      where: { id },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        participants: {
          include: {
            user: { select: { id: true, name: true, email: true } },
          },
        },
        transcript: true,
        tasks: {
          include: {
            assignee: { select: { id: true, name: true } },
          },
        },
        decisions: {
          orderBy: { version: "desc" },
        },
        openQuestions: {
          include: {
            assignee: { select: { id: true, name: true } },
          },
        },
        importantPoints: {
          include: {
            speaker: { select: { id: true, name: true } },
          },
        },
      },
    });
  },

  findAll(orgId: string, query?: MeetingQueryInput) {
    const match = query?.search
      ? {
          contains: query.search.replace(/[\\%_]/g, "\\$&"),
          mode: "insensitive" as const,
        }
      : undefined;
    return prisma.meeting.findMany({
      where: {
        client: { orgId },
        clientId: query?.clientId,
        status: query?.status,
        OR: match ? [{ title: match }, { client: { name: match } }] : undefined,
        scheduledAt: {
          ...(query?.scheduledAfter && { gte: query.scheduledAfter }),
          ...(query?.scheduledBefore && { lte: query.scheduledBefore }),
        },
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        _count: {
          select: {
            participants: true,
            tasks: true,
            decisions: true,
            openQuestions: true,
            importantPoints: true,
          },
        },
      },
      omit: query?.status
        ? { summary: true, speakerMappings: true, preMeetingBrief: true }
        : undefined,
      orderBy: query?.status
        ? [
            ...(query?.status === "ENDED"
              ? [{ endedAt: { sort: "desc" as const, nulls: "last" as const } }]
              : []),
            ...(query?.status === "SCHEDULED"
              ? [{ scheduledAt: "asc" as const }]
              : []),
            { createdAt: "desc" },
            { id: "desc" },
          ]
        : [{ scheduledAt: "desc" }, { id: "desc" }],
      ...applyPagination(query),
    });
  },

  update(id: string, data: UpdateMeetingInput) {
    return prisma.meeting.update({
      where: { id },
      // biome-ignore lint/suspicious/noExplicitAny: prisma input type mismatch
      data: data as any,
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  delete(id: string, orgId: string) {
    // One guarded delete. PostgreSQL cascades to transcript_utterances,
    // transcript and runtime, while independent client work keeps its history.
    return prisma.meeting.delete({
      where: { id, client: { orgId }, status: { not: "LIVE" } },
      select: { id: true },
    });
  },

  async startMeeting(id: string) {
    const meeting = await prisma.meeting.findUnique({
      where: { id },
      select: { status: true },
    });

    if (!meeting) {
      throw new Error("Meeting not found");
    }

    if (meeting.status !== "SCHEDULED") {
      throw new Error(
        `Cannot start meeting with status '${meeting.status}'. Only SCHEDULED meetings can be started.`
      );
    }

    return prisma.meeting.update({
      where: { id },
      data: {
        status: "LIVE",
        startedAt: new Date(),
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        participants: {
          include: {
            user: { select: { id: true, name: true, email: true } },
          },
        },
      },
    });
  },

  async endMeeting(id: string) {
    const meeting = await prisma.meeting.findUnique({
      where: { id },
      select: { status: true },
    });

    if (!meeting) {
      throw new Error("Meeting not found");
    }

    if (meeting.status !== "LIVE") {
      throw new Error(
        `Cannot end meeting with status '${meeting.status}'. Only LIVE meetings can be ended.`
      );
    }

    return prisma.meeting.update({
      where: { id },
      data: {
        status: "ENDED",
        endedAt: new Date(),
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  async cancelMeeting(id: string) {
    const meeting = await prisma.meeting.findUnique({
      where: { id },
      select: { status: true },
    });

    if (!meeting) {
      throw new Error("Meeting not found");
    }

    if (meeting.status !== "SCHEDULED") {
      throw new Error(
        `Cannot cancel meeting with status '${meeting.status}'. Only SCHEDULED meetings can be cancelled.`
      );
    }

    return prisma.meeting.update({
      where: { id },
      data: { status: "CANCELLED" },
    });
  },

  async extractFromMeeting(meetingId: string, data: MeetingExtractionInput) {
    const meeting = await prisma.meeting.findUnique({
      where: { id: meetingId },
      select: { clientId: true },
    });

    if (!meeting) {
      throw new Error("Meeting not found");
    }

    const { clientId } = meeting;

    // Use transaction for atomic creation
    return prisma.$transaction(async (tx) => {
      const decisions = await Promise.all(
        data.decisions.map((d) =>
          tx.decision.create({
            data: {
              clientId,
              meetingId,
              title: d.title,
              content: d.content,
              rationale: d.rationale,
              evidence: d.evidence,
              tags: d.tags,
            },
          })
        )
      );

      const tasks = await Promise.all(
        data.tasks.map((t) =>
          tx.task.create({
            data: {
              clientId,
              meetingId,
              title: t.title,
              description: t.description,
              assigneeId: t.assigneeId,
              dueAt: t.dueAt,
              priority: t.priority,
            },
          })
        )
      );

      const openQuestions = await Promise.all(
        data.openQuestions.map((q) =>
          tx.openQuestion.create({
            data: {
              clientId,
              meetingId,
              question: q.question,
              context: q.context,
              assigneeId: q.assigneeId,
              dueAt: q.dueAt,
            },
          })
        )
      );

      const importantPoints = await Promise.all(
        data.importantPoints.map((p) =>
          tx.importantPoint.create({
            data: {
              clientId,
              meetingId,
              content: p.content,
              category: p.category,
              speakerId: p.speakerId,
              transcriptEvidence: p.transcriptEvidence,
            },
          })
        )
      );

      if (data.summary) {
        await tx.meeting.update({
          where: { id: meetingId },
          data: { summary: data.summary },
        });
      }

      return {
        decisions,
        tasks,
        openQuestions,
        importantPoints,
        summary: data.summary,
      };
    });
  },

  async getProcessingStatus(meetingId: string) {
    const meeting = await prisma.meeting.findUnique({
      where: { id: meetingId },
      select: {
        status: true,
        summary: true,
        transcript: { select: { wordCount: true } },
        runtime: {
          include: {
            stages: {
              where: { stage: "SUMMARY" },
              orderBy: { revision: "desc" },
              take: 1,
              select: { revision: true, finishedAt: true },
            },
          },
        },
      },
    });

    if (!meeting) {
      return null;
    }

    const transcript =
      meeting.transcript?.wordCount === null
        ? await prisma.transcript.findUnique({
            where: { meetingId },
            select: { content: true, wordCount: true },
          })
        : meeting.transcript;

    const stage = meeting.runtime?.stages[0];
    if (stage && meeting.runtime?.sessionId) {
      const sessionId = meeting.runtime.sessionId;
      const statusId =
        stage.revision === 1
          ? sessionId
          : `${sessionId}:summary:${stage.revision}`;
      const valid = hasValidTranscript(transcript);
      const current = await redis.get(
        redisKeys.meetingJobStatus(statusId, "summary")
      );
      const pending = current === "failed" ? "failed" : "processing";
      const finished = valid ? "done" : "failed";
      const summary = stage.finishedAt ? finished : pending;
      return {
        meetingId,
        sessionId,
        steps: { transcribe: finished, summary },
        overall: summary === "done" ? "complete" : summary,
        errorReason: valid ? null : "NO_TRANSCRIPT",
      };
    }
    const sessionId = await redis.get(redisKeys.meetingToSession(meetingId));

    if (sessionId) {
      return this.getActiveSessionStatus(meetingId, sessionId);
    }

    return this.getDbSessionStatus({ ...meeting, transcript });
  },

  async getActiveSessionStatus(meetingId: string, sessionId: string) {
    const transcribeStatus =
      (await redis.get(redisKeys.meetingJobStatus(sessionId, "transcribe"))) ||
      "queued";
    const summaryStatus =
      (await redis.get(redisKeys.meetingJobStatus(sessionId, "summary"))) ||
      "queued";

    let overall = "processing";
    if (transcribeStatus === "done" && summaryStatus === "done") {
      overall = "complete";
    } else if (transcribeStatus === "failed" || summaryStatus === "failed") {
      overall = "failed";
    } else if (transcribeStatus === "queued" && summaryStatus === "queued") {
      overall = "queued";
    }

    let errorReason: "NO_TRANSCRIPT" | null = null;
    if (transcribeStatus === "failed" || summaryStatus === "failed") {
      const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: {
          transcript: {
            select: {
              content: true,
              wordCount: true,
            },
          },
        },
      });
      if (!hasValidTranscript(meeting?.transcript)) {
        errorReason = "NO_TRANSCRIPT";
      }
    }

    return {
      meetingId,
      sessionId,
      steps: {
        transcribe: transcribeStatus,
        summary: summaryStatus,
      },
      overall,
      errorReason,
    };
  },

  // biome-ignore lint/suspicious/noExplicitAny: prisma include returns wider types
  getDbSessionStatus(meeting: any) {
    if (meeting.status === "ENDED") {
      const hasTranscript = hasValidTranscript(meeting.transcript);
      const transcribeStatus = hasTranscript ? "done" : "failed";
      const summaryStatus = meeting.summary ? "done" : "failed";
      const overall =
        transcribeStatus === "done" && summaryStatus === "done"
          ? "complete"
          : "failed";

      return {
        meetingId: meeting.id,
        sessionId: null,
        steps: {
          transcribe: transcribeStatus,
          summary: summaryStatus,
        },
        overall,
        errorReason: hasTranscript ? null : "NO_TRANSCRIPT",
      };
    }

    return {
      meetingId: meeting.id,
      sessionId: null,
      steps: {
        transcribe: "queued",
        summary: "queued",
      },
      overall: "queued",
      errorReason: null,
    };
  },

  async reprocessMeeting(meetingId: string, userId: string) {
    const actor = await prisma.user.findUnique({
      where: { id: userId },
      select: { orgId: true },
    });
    if (!actor?.orgId) {
      throw new ForbiddenError("Meeting access denied");
    }
    const meeting = await prisma.meeting.findUnique({
      where: {
        id: meetingId,
        client: { orgId: actor.orgId },
        participants: { some: { userId } },
      },
      include: {
        client: {
          select: { orgId: true },
        },
        transcript: true,
        runtime: true,
      },
    });

    if (!meeting) {
      throw new Error("Meeting not found");
    }

    const hasTranscript = hasValidTranscript(meeting.transcript);
    let sessionId = meeting.runtime?.sessionId;
    if (!meeting.runtime && hasTranscript) {
      const imported = await importTranscriptRuntime({
        meetingId,
        orgId: actor.orgId,
      });
      sessionId = imported.sessionId;
    }
    if (!sessionId) {
      if (!hasTranscript) {
        throw new Error(
          "Cannot reprocess meeting because transcripts are not available. This usually happens when the meeting did not have any transcription/audio (e.g. it was an accidental meeting)."
        );
      }
      throw new Error("Could not resolve session ID for meeting");
    }

    const orgId = meeting.client.orgId;

    if (meeting.transcript) {
      const { summaryQueue } = await import("@larity/jobs");
      const revision = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM meeting_runtimes WHERE "meetingId"=${meetingId} FOR UPDATE`;
        const latest = await tx.meetingStage.findFirst({
          where: { meetingId, stage: "SUMMARY" },
          orderBy: { revision: "desc" },
        });
        if (latest && !latest.finishedAt) {
          return latest.revision;
        }
        const next = (latest?.revision ?? 0) + 1;
        await tx.meetingStage.create({
          data: {
            meetingId,
            stage: "SUMMARY",
            revision: next,
            dispatch: { create: {} },
          },
        });
        return next;
      });
      const statusId =
        revision === 1 ? sessionId : `${sessionId}:summary:${revision}`;
      await redis.set(
        redisKeys.meetingJobStatus(statusId, "summary"),
        "queued",
        "EX",
        86_400
      );
      const data = { meetingId, sessionId, orgId, revision };
      await enqueueTranscriptionSummary(summaryQueue, data);
      return { success: true, jobId: summaryJobId(data), sessionId };
    }
    const transcribeStatusKey = redisKeys.meetingJobStatus(
      sessionId,
      "transcribe"
    );
    const summaryStatusKey = redisKeys.meetingJobStatus(sessionId, "summary");
    await redis.set(transcribeStatusKey, "queued", "EX", 24 * 60 * 60);
    await redis.set(summaryStatusKey, "queued", "EX", 24 * 60 * 60);

    const { transcribeQueue } = await import("@larity/jobs");
    const job = await transcribeQueue.add("meeting.transcribe", {
      meetingId,
      sessionId,
      orgId,
      s3Prefix: `${orgId}/${meetingId}`,
    });

    return {
      success: true,
      jobId: job.id,
      sessionId,
    };
  },

  async confirmSpeakerMapping(
    meetingIdOrSessionId: string,
    deepgramIndex: string,
    clientMemberId: string
  ) {
    let meetingId = meetingIdOrSessionId;
    const mappedMeetingId = await redis.hget(
      redisKeys.meetingSession(meetingIdOrSessionId),
      "meetingId"
    );
    if (mappedMeetingId) {
      meetingId = mappedMeetingId;
    }

    const meeting = await prisma.meeting.findUnique({
      where: { id: meetingId },
      select: {
        clientId: true,
      },
    });

    if (!meeting) {
      throw new Error("Meeting not found");
    }

    const member = await prisma.clientMember.findUnique({
      where: { id: clientMemberId },
      select: { clientId: true },
    });

    if (!member) {
      throw new NotFoundError("Client member not found");
    }

    if (member.clientId !== meeting.clientId) {
      throw new ForbiddenError(
        "Client member does not belong to the meeting's client"
      );
    }

    const updatePayload = JSON.stringify({ [deepgramIndex]: clientMemberId });

    const result = await prisma.$queryRaw<unknown[]>`
      UPDATE meetings
      SET "speakerMappings" = COALESCE("speakerMappings", '{}'::jsonb) || ${updatePayload}::jsonb
      WHERE id = ${meetingId}
      RETURNING *
    `;

    if (!result || result.length === 0) {
      throw new Error("Meeting not found");
    }

    return result[0];
  },
};
