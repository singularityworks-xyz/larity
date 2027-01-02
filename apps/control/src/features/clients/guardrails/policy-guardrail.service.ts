import { DEFAULT_POLICY_GUARDRAILS } from "@larity/contracts/default-guardrails";
import { prisma } from "../../../lib/prisma";
import type {
  CreatePolicyGuardrailInput,
  UpdatePolicyGuardrailInput,
} from "./policy-guardrail.validator";

export const PolicyGuardrailService = {
  create(data: CreatePolicyGuardrailInput) {
    return prisma.policyGuardrail.create({
      data,
      include: {
        org: { select: { id: true, name: true } },
        client: { select: { id: true, name: true } },
        createdBy: { select: { id: true, name: true, email: true } },
      },
    });
  },

  findById(id: string, orgId: string) {
    return prisma.policyGuardrail.findUnique({
      where: { id, orgId },
      include: {
        org: { select: { id: true, name: true } },
        client: { select: { id: true, name: true } },
        createdBy: { select: { id: true, name: true, email: true } },
      },
    });
  },

  findAll(query?: {
    orgId?: string;
    clientId?: string;
    ruleType?: string;
    severity?: string;
    isActive?: boolean;
  }) {
    return prisma.policyGuardrail.findMany({
      where: {
        orgId: query?.orgId,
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

  findActiveForClient(orgId: string, clientId: string) {
    return prisma.policyGuardrail.findMany({
      where: {
        orgId,
        isActive: true,
        OR: [{ clientId: null }, { clientId }],
      },
      orderBy: [{ severity: "desc" }, { createdAt: "desc" }],
    });
  },

  update(id: string, orgId: string, data: UpdatePolicyGuardrailInput) {
    return prisma.policyGuardrail.update({
      where: { id, orgId },
      data,
      include: {
        org: { select: { id: true, name: true } },
        client: { select: { id: true, name: true } },
      },
    });
  },

  activate(id: string, orgId: string) {
    return prisma.policyGuardrail.update({
      where: { id, orgId },
      data: { isActive: true },
    });
  },

  deactivate(id: string, orgId: string) {
    return prisma.policyGuardrail.update({
      where: { id, orgId },
      data: { isActive: false },
    });
  },

  delete(id: string, orgId: string) {
    return prisma.policyGuardrail.delete({
      where: { id, orgId },
    });
  },

  async seedDefaultForOrg(orgId: string) {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM orgs WHERE id = ${orgId} FOR UPDATE`;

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
