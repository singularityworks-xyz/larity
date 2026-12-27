import { prisma } from "../../../lib/prisma";
import type { CreateOrgInput, UpdateOrgInput } from "./org.validator";

export const OrgService = {
  create(data: CreateOrgInput, creatorUserId: string) {
    return prisma.$transaction(async (tx) => {
      const org = await tx.org.create({
        data,
        include: {
          _count: {
            select: { users: true, clients: true },
          },
        },
      });

      await tx.user.update({
        where: { id: creatorUserId, orgId: null },
        data: {
          orgId: org.id,
          role: "OWNER",
        },
      });

      return org;
    });
  },

  findById(id: string, actorId: string) {
    return prisma.org.findUnique({
      where: { id, users: { some: { id: actorId } } },
      include: {
        _count: {
          select: { users: true, clients: true, policyGuardrails: true },
        },
      },
    });
  },

  findBySlug(slug: string, actorId: string) {
    return prisma.org.findUnique({
      where: { slug, users: { some: { id: actorId } } },
      include: {
        _count: {
          select: { users: true, clients: true },
        },
      },
    });
  },

  findAll(actorId: string, query?: { slug?: string }) {
    return prisma.org.findMany({
      where: {
        users: { some: { id: actorId } },
        slug: query?.slug,
      },
      include: {
        _count: {
          select: { users: true, clients: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });
  },

  update(id: string, data: UpdateOrgInput, actorId: string) {
    return prisma.org.update({
      where: { id, users: { some: { id: actorId, role: "OWNER" } } },
      data,
    });
  },

  delete(id: string, actorId: string) {
    return prisma.org.delete({
      where: { id, users: { some: { id: actorId, role: "OWNER" } } },
    });
  },

  async isOwner(orgId: string, userId: string): Promise<boolean> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { orgId: true, role: true },
    });
    return user?.orgId === orgId && user?.role === "OWNER";
  },
};
