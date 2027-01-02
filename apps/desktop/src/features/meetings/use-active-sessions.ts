import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { viewerQuery } from "../../lib/query";
import { useWindowVisible } from "../../lib/use-window-visible";
import { useAuthSession } from "../auth/use-session";
import type { ActiveSession } from "./types";

export function useActiveSessions(enabled = true) {
  const visible = useWindowVisible();
  const viewer = useAuthSession().user;
  return useQuery({
    ...viewerQuery(["meeting-sessions", "active"], viewer, enabled),
    queryFn: ({ signal }) =>
      api.get<ActiveSession[]>("/meeting-session/active", { signal }),
    staleTime: 5000,
    refetchOnWindowFocus: true,
    refetchInterval: visible ? 5000 : false,
  });
}
