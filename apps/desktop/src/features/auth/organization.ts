import { z } from "zod";
import { api } from "../../lib/api";

export function organizationSlug(value: string): string {
  const slug = value
    .trim()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 64)
    .replace(/^-+|-+$/g, "");
  return slug || `org-${crypto.randomUUID()}`;
}

const orgNameSchema = z.object({
  orgName: z
    .string()
    .trim()
    .min(2, "Organization name must be at least 2 characters")
    .max(255, "Organization name cannot exceed 255 characters"),
});

const inviteCodeSchema = z.object({
  code: z
    .string()
    .trim()
    .min(6, "Invite code must be at least 6 characters")
    .max(64, "Invite code cannot exceed 64 characters"),
});

export function validateOrgInput(
  orgMode: "create" | "join",
  orgName: string,
  inviteCode: string
): string | null {
  if (orgMode === "create") {
    const parsed = orgNameSchema.safeParse({ orgName });
    if (!parsed.success) {
      return parsed.error.issues[0]?.message ?? "Invalid organization name";
    }
  } else {
    const parsed = inviteCodeSchema.safeParse({ code: inviteCode });
    if (!parsed.success) {
      return parsed.error.issues[0]?.message ?? "Invalid invite code";
    }
  }
  return null;
}

export async function createOrgOrJoin(
  orgMode: "create" | "join",
  orgName: string,
  inviteCode: string,
  token?: string
) {
  const init = token ? { headers: { Authorization: `Bearer ${token}` } } : {};
  if (orgMode === "create") {
    const slug = organizationSlug(orgName);
    await api.post("/orgs", { name: orgName.trim(), slug }, init);
  } else {
    await api.post("/orgs/join", { code: inviteCode.trim() }, init);
  }
}
