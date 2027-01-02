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
        status: query?.status as "ACTIVE" | "INACTIVE" | "ARCHIVED" | undefined,
      },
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
      orderBy: { createdAt: "desc" },
      ...applyPagination(query),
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
