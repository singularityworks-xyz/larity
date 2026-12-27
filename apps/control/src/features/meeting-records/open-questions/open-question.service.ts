import { prisma } from "../../../lib/prisma";
import type { RecordAccess } from "../record-access";
import type {
  CreateOpenQuestionInput,
  UpdateOpenQuestionInput,
} from "./open-question.validator";

export const OpenQuestionService = {
  create(access: RecordAccess, data: CreateOpenQuestionInput) {
    const { clientId, meetingId, assigneeId, ...fields } = data;
    return prisma.openQuestion.create({
      data: {
        ...fields,
        ...access.links(clientId, meetingId),
        assignee: access.user(assigneeId),
      },
      include: {
        client: { select: { id: true, name: true } },
        meeting: { select: { id: true, title: true } },
        assignee: { select: { id: true, name: true, email: true } },
      },
    });
  },

  findById(access: RecordAccess, id: string) {
    return prisma.openQuestion.findUnique({
      where: { ...access.questions, id },
      include: {
        client: { select: { id: true, name: true } },
        meeting: { select: { id: true, title: true } },
        assignee: { select: { id: true, name: true, email: true } },
        resolvedByDecision: {
          select: { id: true, title: true, decisionRef: true },
        },
      },
    });
  },

  findAll(
    access: RecordAccess,
    query?: {
      clientId?: string;
      meetingId?: string;
      assigneeId?: string;
      status?: string;
    }
  ) {
    return prisma.openQuestion.findMany({
      where: {
        ...access.questions,
        clientId: query?.clientId,
        meetingId: query?.meetingId,
        assigneeId: query?.assigneeId,
        status: query?.status as "OPEN" | "RESOLVED" | "DEFERRED" | undefined,
      },
      include: {
        client: { select: { id: true, name: true } },
        meeting: { select: { id: true, title: true } },
        assignee: { select: { id: true, name: true, email: true } },
      },
      orderBy: { createdAt: "desc" },
    });
  },

  update(access: RecordAccess, id: string, data: UpdateOpenQuestionInput) {
    const { assigneeId, resolvedByDecisionId, ...fields } = data;
    return prisma.openQuestion.update({
      where: { ...access.editQuestions, id },
      data: {
        ...fields,
        assignee:
          assigneeId === null ? { disconnect: true } : access.user(assigneeId),
        resolvedByDecision: access.changeDecision(
          resolvedByDecisionId,
          "openQuestions",
          id
        ),
      },
      include: {
        client: { select: { id: true, name: true } },
        assignee: { select: { id: true, name: true, email: true } },
        resolvedByDecision: {
          select: { id: true, title: true, decisionRef: true },
        },
      },
    });
  },

  resolve(access: RecordAccess, id: string, decisionId?: string) {
    return prisma.openQuestion.update({
      where: { ...access.editQuestions, id },
      data: {
        status: "RESOLVED",
        resolvedAt: new Date(),
        resolvedByDecision: access.changeDecision(
          decisionId,
          "openQuestions",
          id
        ),
      },
      include: {
        resolvedByDecision: {
          select: { id: true, title: true, decisionRef: true },
        },
      },
    });
  },

  defer(access: RecordAccess, id: string) {
    return prisma.openQuestion.update({
      where: { ...access.editQuestions, id },
      data: { status: "DEFERRED" },
    });
  },

  reopen(access: RecordAccess, id: string) {
    return prisma.openQuestion.update({
      where: { ...access.editQuestions, id },
      data: {
        status: "OPEN",
        resolvedAt: null,
        resolvedByDecisionId: null,
      },
    });
  },

  delete(access: RecordAccess, id: string) {
    return prisma.openQuestion.delete({
      where: { ...access.editQuestions, id },
    });
  },
};
