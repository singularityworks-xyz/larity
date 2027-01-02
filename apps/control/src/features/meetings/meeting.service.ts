import { importTranscriptRuntime } from "@larity/db/meeting-runtime";
import { Prisma } from "@larity/db/prisma";
import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import {
  enqueueTranscriptionSummary,
  summaryJobId,
} from "@larity/jobs/meeting-handoffs";
import { applyPagination } from "../../lib/pagination";
import { prisma } from "../../lib/prisma";
import { recordAccess } from "../meeting-records/record-access";
import type {
  CreateMeetingInput,
  MeetingExtractionInput,
  MeetingQueryInput,
  UpdateMeetingInput,
} from "./meeting.validator";
import { meetingAccess } from "./meeting-access";
import { deleteEmptyMeeting } from "./meeting-deletion";
import { confirmContact } from "./speaker-confirmation";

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
    const utterances = JSON.parse(transcript.content ?? "[]");
    return Array.isArray(utterances) && utterances.length > 0;
  } catch {
    return false;
  }
}

const privateFields = {
  summary: true,
  speakerMappings: true,
  preMeetingBrief: true,
} as const;

export const MeetingService = {
  create(data: CreateMeetingInput, actorId: string) {
    const { clientId, ...fields } = data;
    return prisma.meeting.create({
      data: {
        ...fields,
        client: {
          connect: { id: clientId, org: { users: { some: { id: actorId } } } },
        },
        participants: { create: { userId: actorId, role: "HOST" } },
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  async findHeader(id: string, actorId: string | undefined) {
    const access = await meetingAccess(id, actorId);
    if (!access?.reviewScope) {
      return null;
    }
    return prisma.meeting.findFirst({
      where: access.reviewScope,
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

  async findById(id: string, actorId: string | undefined) {
    const access = await meetingAccess(id, actorId);
    if (!(actorId && access?.reviewScope)) {
      return null;
    }
    const records = recordAccess(actorId);
    return prisma.meeting.findUnique({
      where: access.reviewScope,
      include: {
        client: { select: { id: true, name: true, slug: true } },
        participants: {
          include: {
            user: { select: { id: true, name: true, email: true } },
          },
        },
        transcript: true,
        tasks: {
          where: records.tasks,
          include: {
            assignee: { select: { id: true, name: true } },
          },
        },
        decisions: {
          where: records.read,
          orderBy: { version: "desc" },
        },
        openQuestions: {
          where: records.questions,
          include: {
            assignee: { select: { id: true, name: true } },
          },
        },
        importantPoints: {
          where: records.points,
          include: {
            speaker: { select: { id: true, name: true } },
          },
        },
      },
    });
  },

  async findAll(actorId: string, query?: MeetingQueryInput) {
    const match = query?.search
      ? {
          contains: query.search.replace(/[\\%_]/g, "\\$&"),
          mode: "insensitive" as const,
        }
      : undefined;
    const meetings = await prisma.meeting.findMany({
      omit: privateFields,
      where: {
        clientId: query?.clientId,
        client: { org: { users: { some: { id: actorId } } } },
        status: query?.status as
          | "SCHEDULED"
          | "LIVE"
          | "ENDED"
          | "CANCELLED"
          | undefined,
        OR: match ? [{ title: match }, { client: { name: match } }] : undefined,
        scheduledAt: {
          ...(query?.scheduledAfter && { gte: query.scheduledAfter }),
          ...(query?.scheduledBefore && { lte: query.scheduledBefore }),
        },
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        participants: {
          where: { userId: actorId },
          select: { userId: true },
          take: 1,
        },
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
    return meetings.map(({ participants, ...metadata }) => ({
      ...metadata,
      canReview: participants.length > 0,
    }));
  },

  async update(
    id: string,
    data: UpdateMeetingInput,
    actorId: string | undefined
  ) {
    const access = await meetingAccess(id, actorId);
    if (
      !access?.canManage ||
      (data.summary !== undefined && !access.reviewScope)
    ) {
      return null;
    }
    return prisma.meeting.update({
      where: access.reviewScope ?? access.scope,
      omit: access.reviewScope ? undefined : privateFields,
      data: {
        ...data,
        summary: data.summary === null ? Prisma.DbNull : data.summary,
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  async delete(id: string, actorId: string | undefined) {
    const access = await meetingAccess(id, actorId);
    if (!access?.canManage) {
      return null;
    }
    return deleteEmptyMeeting(access.scope);
  },

  async startMeeting(id: string, actorId: string | undefined) {
    const access = await meetingAccess(id, actorId);
    if (!access?.canManage) {
      throw new Error("Meeting not found");
    }
    const meeting = await prisma.meeting.findUnique({
      where: access.scope,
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
      where: access.reviewScope ?? access.scope,
      omit: access.reviewScope ? undefined : privateFields,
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

  async endMeeting(id: string, actorId: string | undefined) {
    const access = await meetingAccess(id, actorId);
    if (!access?.canManage) {
      throw new Error("Meeting not found");
    }
    const meeting = await prisma.meeting.findUnique({
      where: access.scope,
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
      where: access.reviewScope ?? access.scope,
      omit: access.reviewScope ? undefined : privateFields,
      data: {
        status: "ENDED",
        endedAt: new Date(),
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  async cancelMeeting(id: string, actorId: string | undefined) {
    const access = await meetingAccess(id, actorId);
    if (!access?.canManage) {
      throw new Error("Meeting not found");
    }
    const meeting = await prisma.meeting.findUnique({
      where: access.scope,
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
      where: access.reviewScope ?? access.scope,
      omit: access.reviewScope ? undefined : privateFields,
      data: { status: "CANCELLED" },
    });
  },

  async extractFromMeeting(
    meetingId: string,
    data: MeetingExtractionInput,
    actorId: string | undefined
  ) {
    const access = await meetingAccess(meetingId, actorId);
    if (!(access?.canManage && access.reviewScope)) {
      throw new Error("Meeting not found");
    }
    const { reviewScope, orgId } = access;
    const meeting = await prisma.meeting.findUnique({
      where: reviewScope,
      select: { clientId: true },
    });

    if (!meeting) {
      throw new Error("Meeting not found");
    }

    const links = {
      client: { connect: { id: meeting.clientId, orgId } },
      meeting: { connect: { ...reviewScope, clientId: meeting.clientId } },
    };
    const member = (id: string | undefined) =>
      id ? { connect: { id, orgId } } : undefined;

    // Use transaction for atomic creation
    return prisma.$transaction(async (tx) => {
      const decisions = await Promise.all(
        data.decisions.map((d) =>
          tx.decision.create({
            data: {
              ...links,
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
              ...links,
              title: t.title,
              description: t.description,
              assignee: member(t.assigneeId),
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
              ...links,
              question: q.question,
              context: q.context,
              assignee: member(q.assigneeId),
              dueAt: q.dueAt,
            },
          })
        )
      );

      const importantPoints = await Promise.all(
        data.importantPoints.map((p) =>
          tx.importantPoint.create({
            data: {
              ...links,
              content: p.content,
              category: p.category,
              speaker: member(p.speakerId),
              transcriptEvidence: p.transcriptEvidence,
            },
          })
        )
      );

      if (data.summary) {
        await tx.meeting.update({
          where: reviewScope,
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

  async getProcessingStatus(meetingId: string, actorId: string | undefined) {
    const access = await meetingAccess(meetingId, actorId);
    if (!access?.reviewScope) {
      return null;
    }
    const meeting = await prisma.meeting.findUnique({
      where: access.reviewScope,
      select: {
        id: true,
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
            where: { meetingId, meeting: access.reviewScope },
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
      return this.getActiveSessionStatus(meetingId, sessionId, transcript);
    }

    return this.getDbSessionStatus({ ...meeting, transcript });
  },

  async getActiveSessionStatus(
    meetingId: string,
    sessionId: string,
    transcript: { content?: string; wordCount: number | null } | null
  ) {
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
    if (
      (transcribeStatus === "failed" || summaryStatus === "failed") &&
      !hasValidTranscript(transcript)
    ) {
      errorReason = "NO_TRANSCRIPT";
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
    const access = await meetingAccess(meetingId, userId);
    if (!access?.reviewScope) {
      throw new ForbiddenError("Meeting access denied");
    }
    const meeting = await prisma.meeting.findUnique({
      where: access.reviewScope,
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
        orgId: access.orgId,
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
    clientMemberId: string,
    actorId: string
  ) {
    const confirmed = await confirmContact({
      meetingOrSession: meetingIdOrSessionId,
      index: deepgramIndex,
      actorId,
      clientMemberId,
    });
    if (!confirmed) {
      throw new ForbiddenError(
        "Cannot assign this speaker in the current meeting"
      );
    }
    await redis.publish(
      redisKeys.meetingSpeakerConfirmed(confirmed.sessionId),
      String(confirmed.index)
    );
    return { deepgramIndex: String(confirmed.index), clientMemberId };
  },
};
