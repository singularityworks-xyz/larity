import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api } from "../../lib/api";

export interface OrgInvite {
  code: string;
  createdAt: string;
  expiresAt: string;
  id: string;
  invitedByUser?: { name: string } | null;
  revokedAt?: string | null;
  role: "ADMIN" | "MEMBER";
  usedAt?: string | null;
  usedByUser?: { name: string } | null;
}

interface SessionUser {
  orgId?: string | null;
  role?: string;
}

function toSessionUser(user: unknown): SessionUser | undefined {
  if (!user || typeof user !== "object") {
    return;
  }

  const record = user as Record<string, unknown>;
  return {
    orgId: typeof record.orgId === "string" ? record.orgId : null,
    role: typeof record.role === "string" ? record.role : undefined,
  };
}

function canManageInvites(user: SessionUser | undefined): boolean {
  return user?.role === "OWNER" || user?.role === "ADMIN";
}

export function useOrgInvites(user: unknown) {
  const normalizedUser = toSessionUser(user);
  const orgId = normalizedUser?.orgId;
  const queryClient = useQueryClient();

  const invitesQuery = useQuery({
    queryKey: ["org-invites", orgId],
    refetchInterval: 60_000,
    enabled: Boolean(orgId) && canManageInvites(normalizedUser),
    queryFn: () => api.get<OrgInvite[]>(`/orgs/${orgId}/invites`),
  });

  const createInvite = useMutation({
    mutationFn: (input?: { role?: "ADMIN" | "MEMBER"; ttlHours?: number }) => {
      if (!orgId) {
        throw new Error("Organization not found");
      }
      const payload = {
        role: input?.role ?? "MEMBER",
        ...(input?.ttlHours ? { ttlHours: input.ttlHours } : {}),
      };
      return api.post<OrgInvite>(`/orgs/${orgId}/invites`, payload);
    },
    onSuccess: async (invite) => {
      queryClient.setQueryData<OrgInvite[]>(
        ["org-invites", orgId],
        (items = []) => [
          invite,
          ...items.filter((item) => item.id !== invite.id),
        ]
      );
      await queryClient.invalidateQueries({ queryKey: ["org-invites", orgId] });
    },
  });

  const revokeInvite = useMutation({
    mutationFn: (inviteId: string) =>
      api.delete<{ success: boolean }>(`/orgs/invites/${inviteId}`),
    onSuccess: async (_, id) => {
      queryClient.setQueryData<OrgInvite[]>(["org-invites", orgId], (items) =>
        items?.filter((item) => item.id !== id)
      );
      await queryClient.invalidateQueries({ queryKey: ["org-invites", orgId] });
    },
  });

  return {
    canManage: canManageInvites(normalizedUser),
    invitesQuery,
    createInvite,
    revokeInvite,
  };
}

export function useInviteHistory(user: unknown) {
  const session = toSessionUser(user);
  const orgId = session?.orgId;
  return useInfiniteQuery({
    queryKey: ["org-invites", orgId, "history"],
    enabled: Boolean(orgId) && canManageInvites(session),
    refetchInterval: 60_000,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const query = pageParam ? `?after=${encodeURIComponent(pageParam)}` : "";
      return api.get<{ items: OrgInvite[]; nextCursor?: string }>(
        `/orgs/${orgId}/invites/history${query}`
      );
    },
    getNextPageParam: (page) => page.nextCursor,
  });
}
