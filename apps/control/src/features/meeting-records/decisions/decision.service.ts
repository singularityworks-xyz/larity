import { randomUUID } from "node:crypto";
import { prisma } from "../../../lib/prisma";
import type { RecordAccess } from "../record-access";
import type {
  CreateDecisionInput,
  ReviseDecisionInput,
} from "./decision.validator";

export const DecisionService = {
  create(access: RecordAccess, data: CreateDecisionInput) {
    return prisma.decision.create({
      data: {
        decisionRef: randomUUID(),
        version: 1,
        ...access.links(data.clientId, data.meetingId),
        title: data.title,
        content: data.content,
        rationale: data.rationale,
        evidence: data.evidence,
        tags: data.tags,
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        meeting: { select: { id: true, title: true } },
      },
    });
  },

  async createRevision(
    access: RecordAccess,
    decisionRef: string,
    data: ReviseDecisionInput
  ) {
    const latest = await prisma.decision.findFirst({
      where: { ...access.write, decisionRef },
      orderBy: { version: "desc" },
    });

    if (!latest) {
      throw new Error("Decision not found");
    }

    return prisma.$transaction(async (tx) => {
      await tx.decision.update({
        where: { ...access.write, id: latest.id },
        data: { status: "SUPERSEDED" },
      });

      return tx.decision.create({
        data: {
          decisionRef,
          version: latest.version + 1,
          ...access.links(latest.clientId, latest.meetingId),
          title: data.title ?? latest.title,
          content: data.content ?? latest.content,
          rationale: data.rationale ?? latest.rationale,
          evidence: data.evidence ?? latest.evidence,
          tags: data.tags ?? latest.tags,
          status: "ACTIVE",
        },
        include: {
          client: { select: { id: true, name: true, slug: true } },
          meeting: { select: { id: true, title: true } },
        },
      });
    });
  },

  findById(access: RecordAccess, id: string) {
    return prisma.decision.findUnique({
      where: { ...access.read, id },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        meeting: { select: { id: true, title: true } },
        tasks: {
          where: access.tasks,
          select: { id: true, title: true, status: true },
        },
        resolvedQuestions: {
          where: access.questions,
          select: { id: true, question: true },
        },
      },
    });
  },

  findLatestByRef(access: RecordAccess, decisionRef: string) {
    return prisma.decision.findFirst({
      where: { ...access.read, decisionRef },
      orderBy: { version: "desc" },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        meeting: { select: { id: true, title: true } },
        tasks: {
          where: access.tasks,
          select: { id: true, title: true, status: true },
        },
      },
    });
  },

  findAllVersions(access: RecordAccess, decisionRef: string) {
    return prisma.decision.findMany({
      where: { ...access.read, decisionRef },
      orderBy: { version: "desc" },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        meeting: { select: { id: true, title: true } },
      },
    });
  },

  findByRefAndVersion(
    access: RecordAccess,
    decisionRef: string,
    version: number
  ) {
    return prisma.decision.findUnique({
      where: { ...access.read, decisionRef_version: { decisionRef, version } },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        meeting: { select: { id: true, title: true } },
      },
    });
  },

  async findAll(
    access: RecordAccess,
    query?: {
      clientId?: string;
      meetingId?: string;
      decisionRef?: string;
      status?: string;
    }
  ) {
    if (query?.decisionRef) {
      return DecisionService.findAllVersions(access, query.decisionRef);
    }

    const decisions = await prisma.decision.findMany({
      where: {
        ...access.read,
        clientId: query?.clientId,
        meetingId: query?.meetingId,
        status: query?.status as
          | "ACTIVE"
          | "SUPERSEDED"
          | "REVOKED"
          | undefined,
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
        meeting: { select: { id: true, title: true } },
      },
      orderBy: [{ decisionRef: "asc" }, { version: "desc" }],
    });

    if (!query?.status) {
      const latestVersions = new Map<string, (typeof decisions)[0]>();
      for (const decision of decisions) {
        if (!latestVersions.has(decision.decisionRef)) {
          latestVersions.set(decision.decisionRef, decision);
        }
      }
      return Array.from(latestVersions.values()).sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
      );
    }

    return decisions;
  },

  async revoke(access: RecordAccess, decisionRef: string) {
    const latest = await prisma.decision.findFirst({
      where: { ...access.write, decisionRef, status: "ACTIVE" },
      orderBy: { version: "desc" },
    });

    if (!latest) {
      throw new Error("Active decision not found");
    }

    return prisma.decision.update({
      where: { ...access.write, id: latest.id },
      data: { status: "REVOKED" },
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  deleteByRef(access: RecordAccess, decisionRef: string) {
    return prisma.decision.deleteMany({
      where: { ...access.write, decisionRef },
    });
  },

  deleteById(access: RecordAccess, id: string) {
    return prisma.decision.delete({
      where: { ...access.write, id },
    });
  },
};
