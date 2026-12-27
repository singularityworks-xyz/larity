import { Prisma } from "@larity/db/prisma";
import { prisma } from "../../../lib/prisma";
import type { ClientAccess } from "../client-access";
import type {
  CreateClientMemberInput,
  UpdateClientMemberInput,
} from "./client-member.validator";

function contactFields<T extends UpdateClientMemberInput>(data: T) {
  const { persona, ...fields } = data;
  return {
    ...fields,
    persona:
      persona === null
        ? Prisma.DbNull
        : (persona as Prisma.InputJsonObject | undefined),
  };
}

export const ClientMemberService = {
  create(access: ClientAccess, data: CreateClientMemberInput) {
    const { clientId, ...rest } = data;
    return prisma.clientMember.create({
      data: {
        ...contactFields(rest),
        client: { connect: { id: clientId, ...access.client } },
      },
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  delete(access: ClientAccess, id: string) {
    return prisma.clientMember.delete({
      where: { id, client: access.client },
    });
  },

  update(access: ClientAccess, id: string, data: UpdateClientMemberInput) {
    return prisma.clientMember.update({
      where: { id, client: access.client },
      data: contactFields(data),
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  findById(access: ClientAccess, id: string) {
    return prisma.clientMember.findUnique({
      where: { id, client: access.client },
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  findByClientAndEmail(access: ClientAccess, clientId: string, email: string) {
    return prisma.clientMember.findFirst({
      where: { clientId, email, client: access.client },
      include: {
        client: { select: { id: true, name: true, slug: true } },
      },
    });
  },

  findByClient(access: ClientAccess, clientId: string) {
    return prisma.clientMember.findMany({
      where: { clientId, client: access.client },
      select: access.manager
        ? undefined
        : { id: true, name: true, image: true, role: true },
      orderBy: [{ role: "asc" }, { updatedAt: "desc" }],
    });
  },

  findByEmail(access: ClientAccess, email: string) {
    return prisma.clientMember.findMany({
      where: { email, client: access.client },
      include: {
        client: { select: { id: true, name: true, slug: true, status: true } },
      },
      orderBy: { updatedAt: "desc" },
    });
  },
};
