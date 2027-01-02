import { applyPagination } from "../../../lib/pagination";
import { prisma } from "../../../lib/prisma";
import type { RecordAccess } from "../record-access";
import type {
  CreateTaskInput,
  TaskQueryInput,
  UpdateTaskInput,
} from "./task.validator";

export const TaskService = {
  create(access: RecordAccess, data: CreateTaskInput) {
    const {
      clientId,
      meetingId,
      creatorId,
      assigneeId,
      decisionId,
      ...fields
    } = data;
    return prisma.task.create({
      data: {
        ...fields,
        ...access.links(clientId, meetingId),
        creator: access.user(creatorId),
        assignee: access.user(assigneeId),
        decision: access.linkDecision(decisionId, clientId),
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        meeting: { select: { id: true, title: true } },
        decision: { select: { id: true, title: true, decisionRef: true } },
        assignee: { select: { id: true, name: true, email: true } },
        creator: { select: { id: true, name: true, email: true } },
      },
    });
  },

  findById(access: RecordAccess, id: string) {
    return prisma.task.findUnique({
      where: { ...access.tasks, id },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        meeting: { select: { id: true, title: true } },
        decision: { select: { id: true, title: true, decisionRef: true } },
        assignee: { select: { id: true, name: true, email: true } },
        creator: { select: { id: true, name: true, email: true } },
      },
    });
  },

  findAll(access: RecordAccess, query?: TaskQueryInput) {
    return prisma.task.findMany({
      where: {
        ...access.tasks,
        clientId: query?.clientId,
        status: query?.status as
          | "OPEN"
          | "IN_PROGRESS"
          | "BLOCKED"
          | "DONE"
          | "CANCELLED"
          | undefined,
        priority: query?.priority as
          | "LOW"
          | "MEDIUM"
          | "HIGH"
          | "CRITICAL"
          | undefined,
        assigneeId: query?.assigneeId,
        meetingId: query?.meetingId,
        decisionId: query?.decisionId,
        dueAt: {
          ...(query?.dueBefore && { lte: query.dueBefore }),
          ...(query?.dueAfter && { gte: query.dueAfter }),
        },
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        meeting: { select: { id: true, title: true } },
        decision: { select: { id: true, title: true, decisionRef: true } },
        assignee: { select: { id: true, name: true, email: true } },
        creator: { select: { id: true, name: true, email: true } },
      },
      orderBy: [{ priority: "desc" }, { dueAt: "asc" }, { createdAt: "desc" }],
      ...applyPagination(query),
    });
  },

  update(access: RecordAccess, id: string, data: UpdateTaskInput) {
    const { assigneeId, decisionId, ...fields } = data;
    return prisma.task.update({
      where: { ...access.editTasks, id },
      data: {
        ...fields,
        assignee:
          assigneeId === null ? { disconnect: true } : access.user(assigneeId),
        decision: access.changeDecision(decisionId, "tasks", id),
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        meeting: { select: { id: true, title: true } },
        decision: { select: { id: true, title: true, decisionRef: true } },
        assignee: { select: { id: true, name: true, email: true } },
        creator: { select: { id: true, name: true, email: true } },
      },
    });
  },

  delete(access: RecordAccess, id: string) {
    return prisma.task.delete({
      where: { ...access.editTasks, id },
    });
  },

  async markComplete(access: RecordAccess, id: string) {
    const task = await prisma.task.findUnique({
      where: { ...access.editTasks, id },
      select: { status: true },
    });

    if (!task) {
      throw new Error("Task not found");
    }

    if (task.status === "CANCELLED") {
      throw new Error("Cannot complete a cancelled task");
    }

    if (task.status === "DONE") {
      throw new Error("Task is already completed");
    }

    return prisma.task.update({
      where: { ...access.editTasks, id },
      data: {
        status: "DONE",
        completedAt: new Date(),
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        assignee: { select: { id: true, name: true, email: true } },
      },
    });
  },

  async markOpen(access: RecordAccess, id: string) {
    const task = await prisma.task.findUnique({
      where: { ...access.editTasks, id },
      select: { status: true },
    });

    if (!task) {
      throw new Error("Task not found");
    }

    if (task.status === "CANCELLED") {
      throw new Error("Cannot reopen a cancelled task");
    }

    return prisma.task.update({
      where: { ...access.editTasks, id },
      data: {
        status: "OPEN",
        completedAt: null,
      },
    });
  },

  async markInProgress(access: RecordAccess, id: string) {
    const task = await prisma.task.findUnique({
      where: { ...access.editTasks, id },
      select: { status: true },
    });

    if (!task) {
      throw new Error("Task not found");
    }

    if (task.status === "CANCELLED" || task.status === "DONE") {
      throw new Error(`Cannot start a ${task.status.toLowerCase()} task`);
    }

    return prisma.task.update({
      where: { ...access.editTasks, id },
      data: { status: "IN_PROGRESS" },
    });
  },

  async markBlocked(access: RecordAccess, id: string) {
    const task = await prisma.task.findUnique({
      where: { ...access.editTasks, id },
      select: { status: true },
    });

    if (!task) {
      throw new Error("Task not found");
    }

    if (task.status === "CANCELLED" || task.status === "DONE") {
      throw new Error(`Cannot block a ${task.status.toLowerCase()} task`);
    }

    return prisma.task.update({
      where: { ...access.editTasks, id },
      data: { status: "BLOCKED" },
    });
  },
};
