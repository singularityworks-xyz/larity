import { prisma } from "../../../lib/prisma";
import type { CreateUserInput, UpdateUserInput } from "./user.validator";

const memberOf = (id: string) => ({ users: { some: { id } } });

async function managerScope(actorId: string) {
  const actor = await prisma.user.findUnique({
    where: { id: actorId },
    select: { orgId: true, role: true },
  });
  if (!(actor?.orgId && (actor.role === "OWNER" || actor.role === "ADMIN"))) {
    return null;
  }
  return {
    orgId: actor.orgId,
    org: { users: { some: { id: actorId, role: actor.role } } },
  };
}

export const UserService = {
  async create(data: CreateUserInput, actorId: string) {
    const scope = await managerScope(actorId);
    const { orgId, ...profile } = data;
    if (
      !scope ||
      profile.role === "OWNER" ||
      (orgId && orgId !== scope.orgId)
    ) {
      return null;
    }
    return prisma.user.create({
      data: {
        ...profile,
        org: { connect: { id: scope.orgId, ...scope.org } },
        emailVerified: false,
      },
      include: {
        org: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  findById(id: string, actorId: string) {
    return prisma.user.findUnique({
      where: id === actorId ? { id } : { id, org: memberOf(actorId) },
      include: {
        org: { select: { id: true, name: true, slug: true } },
        _count: {
          select: {
            assignedTasks: true,
            createdTasks: true,
          },
        },
      },
    });
  },

  findByEmail(email: string, actorId: string) {
    return prisma.user.findUnique({
      where: { email, org: memberOf(actorId) },
      include: {
        org: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  findAll(actorId: string, query?: { orgId?: string; role?: string }) {
    return prisma.user.findMany({
      where: {
        org: memberOf(actorId),
        orgId: query?.orgId,
        role: query?.role as "OWNER" | "ADMIN" | "MEMBER" | undefined,
      },
      include: {
        org: { select: { id: true, name: true, slug: true } },
        _count: {
          select: { assignedTasks: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });
  },

  async update(id: string, data: UpdateUserInput, actorId: string) {
    // Email belongs to the authenticated account. Ownership is only granted
    // when the user creates their organization.
    if (data.email || data.role === "OWNER" || (id === actorId && data.role)) {
      return null;
    }
    const scope = id === actorId ? null : await managerScope(actorId);
    if (id !== actorId && !scope) {
      return null;
    }
    return prisma.user.update({
      where: scope ? { id, ...scope, role: { not: "OWNER" } } : { id },
      data,
      include: {
        org: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  async delete(id: string, actorId: string) {
    const scope = await managerScope(actorId);
    if (id === actorId || !scope) {
      return null;
    }
    return prisma.user.delete({
      where: { id, ...scope, role: { not: "OWNER" } },
    });
  },

  getClientAssignments(email: string, actorId: string) {
    return prisma.clientMember.findMany({
      where: { email, client: { org: memberOf(actorId) } },
      include: {
        client: {
          select: {
            id: true,
            name: true,
            slug: true,
            status: true,
            industry: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });
  },
};
