import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { viewerQuery } from "../../lib/query";
import { useAuthSession } from "../auth/use-session";
import type { ActiveSession } from "./types";

export function useActiveSessions() {
  const viewer = useAuthSession().user;
  return useQuery({
    ...viewerQuery(["meeting-sessions", "active"], viewer),
    queryFn: () => api.get<ActiveSession[]>("/meeting-session/active"),
    refetchInterval: 5000,
  });
}
