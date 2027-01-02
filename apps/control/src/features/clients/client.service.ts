import { applyPagination } from "../../lib/pagination";
import { prisma } from "../../lib/prisma";
import type {
  ClientQueryInput,
  CreateClientInput,
  UpdateClientInput,
} from "./client.validator";

export const ClientService = {
  create({ members, slug, ...data }: CreateClientInput) {
    const generated = data.name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 80)
      .replace(/^-|-$/g, "");
    return prisma.client.create({
      data: {
        ...data,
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

  findAll(query?: ClientQueryInput) {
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

  getTasks(clientId: string, orgId: string, query: ClientQueryInput) {
    return prisma.task.findMany({
      where: {
        clientId,
        client: { orgId },
        ...(query.commitments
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
