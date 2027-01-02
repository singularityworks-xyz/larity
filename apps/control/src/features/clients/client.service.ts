import { applyPagination } from "../../lib/pagination";
import { prisma } from "../../lib/prisma";
import type {
  ClientQueryInput,
  CreateClientInput,
  UpdateClientInput,
} from "./client.validator";
import type { ClientAccess } from "./client-access";

export const ClientService = {
  create(access: ClientAccess, data: Omit<CreateClientInput, "orgId">) {
    return prisma.client.create({
      data: {
        ...data,
        org: { connect: { id: access.orgId, ...access.client.org } },
      },
      include: {
        org: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  findById(access: ClientAccess, id: string) {
    return prisma.client.findUnique({
      where: { id, ...access.client },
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

  findByOrgAndSlug(access: ClientAccess, orgId: string, slug: string) {
    return prisma.client.findUnique({
      where: { orgId_slug: { orgId, slug }, ...access.client },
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

  findAll(access: ClientAccess, query?: ClientQueryInput) {
    return prisma.client.findMany({
      where: {
        ...access.client,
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

  update(access: ClientAccess, id: string, data: UpdateClientInput) {
    return prisma.client.update({
      where: { id, ...access.client },
      data,
      include: {
        org: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  delete(access: ClientAccess, id: string) {
    return prisma.client.delete({
      where: { id, ...access.client },
    });
  },
};
