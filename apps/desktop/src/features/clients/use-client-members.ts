import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { viewerQuery } from "../../lib/query";
import { type AuthUser, useAuthSession } from "../auth/use-session";
import type { ClientMember } from "./types";

export function contactDirectory(
  clientId: string,
  viewer: Pick<AuthUser, "id" | "orgId" | "role"> | undefined
) {
  return {
    query: viewerQuery(
      ["client-members", clientId, viewer?.role],
      viewer,
      Boolean(clientId)
    ),
    canManage: viewer?.role === "OWNER" || viewer?.role === "ADMIN",
  };
}
export function useClientMembers(clientId: string) {
  const { query, canManage } = contactDirectory(
    clientId,
    useAuthSession().user
  );
  const { data, isLoading, isError } = useQuery({
    ...query,
    queryFn: (): Promise<ClientMember[]> =>
      api.get<ClientMember[]>(`/clients/${clientId}/members`),
  });
  return {
    data,
    isLoading,
    isError,
    canManage,
  };
}
