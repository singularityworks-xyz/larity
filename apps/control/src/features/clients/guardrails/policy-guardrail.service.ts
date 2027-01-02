import { DEFAULT_POLICY_GUARDRAILS } from "@larity/contracts/default-guardrails";
import { prisma } from "../../../lib/prisma";
import type { ClientAccess } from "../client-access";
import type {
  CreatePolicyGuardrailInput,
  UpdatePolicyGuardrailInput,
} from "./policy-guardrail.validator";

export const PolicyGuardrailService = {
  create(access: ClientAccess, data: CreatePolicyGuardrailInput) {
    const { orgId: _, createdById: __, clientId, ...fields } = data;
    const { orgId } = access;
    return prisma.policyGuardrail.create({
      data: {
        ...fields,
        org: { connect: { id: orgId, ...access.policy.org } },
        client: clientId ? { connect: { id: clientId, orgId } } : undefined,
        createdBy: { connect: { id: access.userId, orgId } },
      },
      include: {
        org: { select: { id: true, name: true } },
        client: { select: { id: true, name: true } },
        createdBy: { select: { id: true, name: true, email: true } },
      },
    });
  },

  async findById(access: ClientAccess, id: string) {
    const policy = await prisma.policyGuardrail.findUnique({
      where: { id, ...access.policy },
      include: {
        org: { select: { id: true, name: true } },
        client: { select: { id: true, name: true } },
      },
    });
    if (!policy) {
      return null;
    }
    // An organization keeps its rules when a creator transfers. Never return
    // the creator's new directory details to the previous organization.
    const createdBy = policy.createdById
      ? await prisma.user.findUnique({
          where: { id: policy.createdById, orgId: access.orgId },
          select: { id: true, name: true, email: true },
        })
      : null;
    return { ...policy, createdBy, createdById: createdBy?.id ?? null };
  },

  findAll(
    access: ClientAccess,
    query?: {
      orgId?: string;
      clientId?: string;
      ruleType?: string;
      severity?: string;
      isActive?: boolean;
    }
  ) {
    return prisma.policyGuardrail.findMany({
      omit: { createdById: true },
      where: {
        ...access.policy,
        clientId: query?.clientId,
        ruleType: query?.ruleType as
          | "NDA"
          | "LEGAL"
          | "TERMINOLOGY"
          | "INTERNAL"
          | "CUSTOM"
          | undefined,
        severity: query?.severity as "INFO" | "WARNING" | "BLOCK" | undefined,
        isActive: query?.isActive,
      },
      include: {
        org: { select: { id: true, name: true } },
        client: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: "desc" },
    });
  },

  findActiveForClient(access: ClientAccess, clientId: string) {
    return prisma.policyGuardrail.findMany({
      omit: { createdById: true },
      where: {
        ...access.policy,
        org: { ...access.policy.org, clients: { some: { id: clientId } } },
        isActive: true,
        OR: [{ clientId: null }, { clientId }],
      },
      orderBy: [{ severity: "desc" }, { createdAt: "desc" }],
    });
  },

  update(access: ClientAccess, id: string, data: UpdatePolicyGuardrailInput) {
    return prisma.policyGuardrail.update({
      omit: { createdById: true },
      where: { id, ...access.policy },
      data,
      include: {
        org: { select: { id: true, name: true } },
        client: { select: { id: true, name: true } },
      },
    });
  },

  activate(access: ClientAccess, id: string) {
    return prisma.policyGuardrail.update({
      omit: { createdById: true },
      where: { id, ...access.policy },
      data: { isActive: true },
    });
  },

  deactivate(access: ClientAccess, id: string) {
    return prisma.policyGuardrail.update({
      omit: { createdById: true },
      where: { id, ...access.policy },
      data: { isActive: false },
    });
  },

  delete(access: ClientAccess, id: string) {
    return prisma.policyGuardrail.delete({
      where: { id, ...access.policy },
    });
  },

  async seedDefaultForOrg(access: ClientAccess) {
    const { orgId } = access;
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM orgs WHERE id = ${orgId} FOR UPDATE`;

      const current = await tx.user.findUnique({
        where: { id: access.userId, orgId },
        select: { id: true },
      });
      if (!current) {
        return null;
      }

      const existingCount = await tx.policyGuardrail.count({
        where: { orgId, clientId: null },
      });

      if (existingCount > 0) {
        return {
          seeded: false,
          message: "Guardrails already exist for this org.",
        };
      }

      const payload = DEFAULT_POLICY_GUARDRAILS.map((g) => ({
        ...g,
        orgId,
        ruleType: g.ruleType as
          | "NDA"
          | "LEGAL"
          | "TERMINOLOGY"
          | "INTERNAL"
          | "CUSTOM",
        severity: g.severity as "INFO" | "WARNING" | "BLOCK",
      }));

      await tx.policyGuardrail.createMany({
        data: payload,
      });

      return { seeded: true, count: payload.length };
    });
  },
};
