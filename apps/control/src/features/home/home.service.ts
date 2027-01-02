import type { Prisma } from "@larity/db/prisma";
import { prisma } from "../../lib/prisma";
import { recordAccess } from "../meeting-records/record-access";

function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function endOfToday(): Date {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d;
}

function toBriefStatus(
  preMeetingBrief: Prisma.JsonValue | null | undefined
): "prepped" | "not_prepped" {
  return preMeetingBrief ? "prepped" : "not_prepped";
}

function computeDurationMs(
  startedAt: Date | null,
  endedAt: Date | null
): number | null {
  if (!(startedAt && endedAt)) {
    return null;
  }
  return endedAt.getTime() - startedAt.getTime();
}

function minutesUntil(date: Date): number {
  return Math.max(0, Math.ceil((date.getTime() - Date.now()) / 60_000));
}

type TaskQueue = "upcoming" | "overdue";

async function getTaskQueue(
  userId: string,
  orgId: string,
  queue: TaskQueue,
  skip = 0,
  take = 20,
  now = new Date()
) {
  const horizon = new Date(now);
  horizon.setDate(horizon.getDate() + 7);
  const where: Prisma.TaskWhereInput = {
    assigneeId: userId,
    client: { ...recordAccess(userId).member.client, orgId },
    OR: [
      { meetingId: null },
      { meeting: { participants: { some: { userId } } } },
    ],
    status: { in: ["OPEN", "IN_PROGRESS", "BLOCKED"] },
    dueAt: queue === "overdue" ? { lt: now } : { gte: now, lt: horizon },
  };
  const [total, tasks] = await Promise.all([
    prisma.task.count({ where }),
    prisma.task.findMany({
      where,
      orderBy: [{ dueAt: "asc" }, { id: "asc" }],
      skip,
      take,
      select: {
        id: true,
        title: true,
        dueAt: true,
        client: { select: { id: true, name: true } },
        meeting: { select: { id: true, title: true } },
      },
    }),
  ]);
  return {
    total,
    items: tasks.map((task) => ({
      ...task,
      dueAt: task.dueAt?.toISOString() ?? null,
    })),
  };
}

export interface HomeData {
  dueTasks: Awaited<ReturnType<typeof getTaskQueue>>;
  nextMeeting: {
    id: string;
    title: string;
    client: { id: string; name: string; slug: string };
    scheduledAt: string | null;
    briefStatus: "prepped" | "not_prepped";
    attendeeCount: number;
    canStart: boolean;
    startsInMinutes: number;
  } | null;
  openCommitments: Array<{
    id: string;
    content: string;
    client: { id: string; name: string };
    meetingId: string | null;
    meetingTitle: string | null;
    createdAt: string;
  }>;
  overdueTasks: Awaited<ReturnType<typeof getTaskQueue>>;
  recentActivity: Array<{
    id: string;
    title: string;
    client: { id: string; name: string };
    endedAt: string | null;
    durationMs: number | null;
    decisionsExtracted: number;
    tasksCreated: number;
    commitmentsCaptured: number;
  }>;
  todayMeetingCount: number;
  todayMeetings: Array<{
    id: string;
    title: string;
    client: { id: string; name: string };
    scheduledAt: string | null;
    status: string;
    attendeeCount: number;
    canStart: boolean;
    briefStatus: "prepped" | "not_prepped";
  }>;
}

export const HomeService = {
  getTaskQueue,

  async getHome(userId: string, orgId: string): Promise<HomeData> {
    const now = new Date();
    const client = { ...recordAccess(userId).member.client, orgId };
    const participants = { some: { userId } };
    const todayStart = startOfToday();
    const todayEnd = endOfToday();

    const [
      nextMeeting,
      todayMeetings,
      recentActivity,
      openCommitments,
      dueTasks,
      overdueTasks,
      todayMeetingCount,
    ] = await Promise.all([
      prisma.meeting.findFirst({
        where: {
          client,
          participants,
          status: "SCHEDULED",
          scheduledAt: { gte: now },
        },
        orderBy: { scheduledAt: "asc" },
        select: {
          id: true,
          title: true,
          scheduledAt: true,
          preMeetingBrief: true,
          client: { select: { id: true, name: true, slug: true } },
          _count: { select: { participants: true } },
          participants: { where: { role: "HOST" }, select: { userId: true } },
        },
      }),
      prisma.meeting.findMany({
        where: {
          client,
          OR: [{ status: "LIVE" }, { status: "SCHEDULED", participants }],
          scheduledAt: { gte: todayStart, lte: todayEnd },
        },
        orderBy: { scheduledAt: "asc" },
        select: {
          id: true,
          title: true,
          scheduledAt: true,
          status: true,
          preMeetingBrief: true,
          client: { select: { id: true, name: true } },
          _count: { select: { participants: true } },
          participants: { where: { role: "HOST" }, select: { userId: true } },
        },
      }),
      prisma.meeting.findMany({
        where: { client, participants, status: "ENDED" },
        orderBy: { endedAt: "desc" },
        take: 5,
        select: {
          id: true,
          title: true,
          startedAt: true,
          endedAt: true,
          client: { select: { id: true, name: true } },
          _count: {
            select: {
              tasks: true,
              decisions: true,
              importantPoints: {
                where: {
                  category: "COMMITMENT",
                  OR: [
                    { commitmentStatus: null },
                    { commitmentStatus: { in: ["tentative", "confirmed"] } },
                  ],
                },
              },
            },
          },
        },
      }),
      prisma.importantPoint.findMany({
        where: {
          category: "COMMITMENT",
          ...recordAccess(userId).read,
          AND: [
            {
              OR: [
                { commitmentStatus: null },
                { commitmentStatus: { in: ["tentative", "confirmed"] } },
              ],
            },
          ],
          speakerId: userId,
        },
        orderBy: { createdAt: "desc" },
        take: 3,
        select: {
          id: true,
          content: true,
          createdAt: true,
          client: { select: { id: true, name: true } },
          meeting: { select: { id: true, title: true } },
        },
      }),
      getTaskQueue(userId, orgId, "upcoming", 0, 3, now),
      getTaskQueue(userId, orgId, "overdue", 0, 2, now),
      prisma.meeting.count({
        where: {
          client,
          participants,
          status: { in: ["SCHEDULED", "LIVE", "ENDED"] },
          scheduledAt: { gte: todayStart, lte: todayEnd },
        },
      }),
    ]);

    return {
      dueTasks,
      overdueTasks,
      todayMeetingCount,
      nextMeeting: nextMeeting
        ? {
            id: nextMeeting.id,
            title: nextMeeting.title,
            client: nextMeeting.client,
            scheduledAt: nextMeeting.scheduledAt?.toISOString() ?? null,
            briefStatus: toBriefStatus(nextMeeting.preMeetingBrief),
            attendeeCount: nextMeeting._count.participants ?? 0,
            canStart:
              !nextMeeting.participants.length ||
              nextMeeting.participants.some((host) => host.userId === userId),
            startsInMinutes: minutesUntil(nextMeeting.scheduledAt ?? now),
          }
        : null,

      todayMeetings: todayMeetings.map((m) => ({
        id: m.id,
        title: m.title,
        client: m.client,
        scheduledAt: m.scheduledAt?.toISOString() ?? null,
        status: m.status,
        attendeeCount: m._count.participants ?? 0,
        canStart:
          !m.participants.length ||
          m.participants.some((host) => host.userId === userId),
        briefStatus: toBriefStatus(m.preMeetingBrief),
      })),

      recentActivity: recentActivity.map((m) => ({
        id: m.id,
        title: m.title,
        client: m.client,
        endedAt: m.endedAt?.toISOString() ?? null,
        durationMs: computeDurationMs(m.startedAt, m.endedAt),
        decisionsExtracted: m._count.decisions,
        tasksCreated: m._count.tasks,
        commitmentsCaptured: m._count.importantPoints,
      })),

      openCommitments: openCommitments.map((c) => ({
        id: c.id,
        content: c.content,
        client: c.client,
        meetingId: c.meeting?.id ?? null,
        meetingTitle: c.meeting?.title ?? null,
        createdAt: c.createdAt.toISOString(),
      })),
    };
  },
};
