import { applyPagination } from "../../lib/pagination";
import { prisma } from "../../lib/prisma";
import type {
  ClientQueryInput,
  ClientTaskInput,
  ClientTaskQuery,
  CreateClientInput,
  UpdateClientInput,
} from "./client.validator";

export const ClientService = {
  create({ members, slug, requestId, policies, ...data }: CreateClientInput) {
    const generated = data.name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 80)
      .replace(/^-|-$/g, "");
    return prisma.client.create({
      data: {
        ...data,
        ...(requestId ? { id: requestId } : {}),
        ...(policies?.length
          ? {
              policyGuardrails: {
                create: policies.map((policy) => ({
                  ...policy,
                  orgId: data.orgId,
                  sourceType: "MANUAL" as const,
                })),
              },
            }
          : {}),
        slug:
          slug ?? `${generated || "client"}-${crypto.randomUUID().slice(0, 8)}`,
        ...(members?.length ? { members: { create: members } } : {}),
      },
      include: {
        org: { select: { id: true, name: true, slug: true } },
        members: true,
      },
    });
  },

  findCreated(id: string, orgId: string) {
    return prisma.client.findUnique({
      where: { id, orgId },
      include: {
        members: true,
        org: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  findById(id: string, orgId: string) {
    return prisma.client.findUnique({
      where: { id, orgId },
      include: {
        org: { select: { id: true, name: true, slug: true } },
        _count: {
          select: {
            members: true,
            meetings: true,
            tasks: true,
            decisions: true,
            openQuestions: true,
            documents: true,
          },
        },
      },
    });
  },

  findByOrgAndSlug(orgId: string, slug: string) {
    return prisma.client.findUnique({
      where: { orgId_slug: { orgId, slug } },
      include: {
        org: { select: { id: true, name: true, slug: true } },
        _count: {
          select: {
            members: true,
            meetings: true,
            tasks: true,
            decisions: true,
          },
        },
      },
    });
  },

  findAll(query?: ClientQueryInput, userId?: string) {
    const openStatus = {
      in: ["OPEN", "IN_PROGRESS", "BLOCKED"] as (
        | "OPEN"
        | "IN_PROGRESS"
        | "BLOCKED"
      )[],
    };
    return prisma.client.findMany({
      where: {
        orgId: query?.orgId,
        ...(query?.pinned && userId ? { pins: { some: { userId } } } : {}),
        ...(query?.search
          ? {
              OR: [
                { name: { contains: query.search, mode: "insensitive" } },
                { industry: { contains: query.search, mode: "insensitive" } },
                {
                  members: {
                    some: {
                      name: { contains: query.search, mode: "insensitive" },
                    },
                  },
                },
              ],
            }
          : {}),
        ...(query?.commitments
          ? { tasks: { some: { status: openStatus } } }
          : {}),
        status: query?.status as "ACTIVE" | "INACTIVE" | "ARCHIVED" | undefined,
      },
      include: {
        members: {
          take: 3,
          orderBy: { name: "asc" },
          select: { id: true, name: true, image: true },
        },
        meetings: {
          take: 1,
          where: { status: "ENDED" },
          orderBy: { endedAt: "desc" },
          select: { endedAt: true },
        },
        org: { select: { id: true, name: true, slug: true } },
        _count: {
          select: {
            members: true,
            meetings: true,
            tasks: { where: { status: openStatus } },
            decisions: true,
          },
        },
      },
      orderBy: [
        {
          [(
            {
              name: "name",
              updated: "updatedAt",
              created: "createdAt",
            } as const
          )[query?.sort ?? "created"]]: query?.sort === "name" ? "asc" : "desc",
        },
        { id: "asc" },
      ],
      ...applyPagination(query),
    });
  },

  overview(id: string, orgId: string) {
    return prisma.client.findUnique({
      where: { id, orgId },
      select: {
        members: {
          take: 4,
          orderBy: { createdAt: "desc" },
          select: { id: true, name: true, createdAt: true },
        },
        tasks: {
          take: 4,
          where: { status: "DONE", completedAt: { not: null } },
          orderBy: { completedAt: "desc" },
          select: { id: true, title: true, completedAt: true, meetingId: true },
        },

        decisions: {
          where: { status: "ACTIVE" },
          orderBy: [{ createdAt: "desc" }, { id: "asc" }],
          take: 5,
          select: {
            id: true,
            title: true,
            content: true,
            meetingId: true,
            createdAt: true,
          },
        },
        openQuestions: {
          where: { status: "OPEN" },
          orderBy: [{ createdAt: "desc" }, { id: "asc" }],
          take: 5,
          select: { id: true, question: true, meetingId: true },
        },
        meetings: {
          where: { status: "ENDED" },
          orderBy: [
            { endedAt: { sort: "desc", nulls: "last" } },
            { id: "asc" },
          ],
          take: 6,
          select: { id: true, title: true, endedAt: true, summary: true },
        },
        policyGuardrails: {
          where: { isActive: true },
          orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
          take: 5,
          select: { id: true, name: true },
        },
      },
    });
  },

  getTasks(clientId: string, orgId: string, query: ClientTaskQuery) {
    return prisma.task.findMany({
      where: {
        clientId,
        client: { orgId },
        ...(query.overdue ? { dueAt: { lt: new Date() } } : {}),
        ...(query.taskStatus ? { status: query.taskStatus } : {}),
        ...(query.commitments || query.overdue
          ? { status: { in: ["OPEN", "IN_PROGRESS", "BLOCKED"] } }
          : {}),
      },
      include: {
        assignee: { select: { name: true } },
        meeting: { select: { id: true, title: true } },
      },
      orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }, { id: "asc" }],
      ...applyPagination(query),
    });
  },

  createTask(clientId: string, creatorId: string, data: ClientTaskInput) {
    return prisma.task.create({
      data: {
        ...data,
        clientId,
        creatorId,
        completedAt: data.status === "DONE" ? new Date() : null,
      },
    });
  },

  updateTask(
    clientId: string,
    orgId: string,
    id: string,
    data: ClientTaskInput
  ) {
    return prisma.task.updateMany({
      where: { id, clientId, client: { orgId } },
      data: {
        ...data,
        completedAt: data.status === "DONE" ? new Date() : null,
      },
    });
  },

  setTaskDone(clientId: string, orgId: string, id: string, done: boolean) {
    return prisma.task.updateMany({
      where: { id, clientId, client: { orgId }, status: { not: "CANCELLED" } },
      data: {
        status: done ? "DONE" : "OPEN",
        completedAt: done ? new Date() : null,
      },
    });
  },

  update(id: string, orgId: string, data: UpdateClientInput) {
    return prisma.client.update({
      where: { id, orgId },
      data,
      include: {
        org: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  delete(id: string, orgId: string) {
    return prisma.client.delete({
      where: { id, orgId },
    });
  },
};
