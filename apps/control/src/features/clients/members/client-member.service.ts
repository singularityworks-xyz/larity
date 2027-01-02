import { prisma } from "../../../lib/prisma";
import type {
  CreateClientMemberInput,
  UpdateClientMemberInput,
} from "./client-member.validator";

export const ClientMemberService = {
  create(data: CreateClientMemberInput) {
    const { clientId, ...rest } = data;
    return prisma.clientMember.create({
      data: {
        ...rest,
        client: { connect: { id: clientId } },
        // biome-ignore lint/suspicious/noExplicitAny: prisma nested create type mismatch
      } as any,
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  delete(id: string, orgId: string) {
    return prisma.clientMember.delete({
      where: { id, client: { orgId } },
    });
  },

  update(id: string, data: UpdateClientMemberInput, orgId: string) {
    return prisma.clientMember.update({
      where: { id, client: { orgId } },
      // biome-ignore lint/suspicious/noExplicitAny: prisma input type mismatch
      data: data as any,
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  findById(id: string) {
    return prisma.clientMember.findUnique({
      where: { id },
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  findByClientAndEmail(clientId: string, email: string) {
    return prisma.clientMember.findFirst({
      where: { clientId, email },
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  findByClient(clientId: string) {
    return prisma.clientMember.findMany({
      where: { clientId },
      include: {
        _count: {
          select: {
            meetingParticipations: { where: { attendedAt: { not: null } } },
          },
        },
        meetingParticipations: {
          take: 1,
          where: { attendedAt: { not: null } },
          orderBy: { attendedAt: "desc" },
          select: { attendedAt: true },
        },
      },
      orderBy: [{ role: "asc" }, { updatedAt: "desc" }],
    });
  },

  findByEmail(email: string) {
    return prisma.clientMember.findMany({
      where: { email },
      include: {
        client: { select: { id: true, name: true, slug: true, status: true } },
      },
      orderBy: { updatedAt: "desc" },
    });
  },
};
