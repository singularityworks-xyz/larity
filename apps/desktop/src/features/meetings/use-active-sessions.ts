import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useWindowVisible } from "../../lib/use-window-visible";
import type { ActiveSession } from "./types";

export function useActiveSessions(enabled = true) {
  const visible = useWindowVisible();
  return useQuery({
    enabled,
    queryKey: ["meeting-sessions", "active"],
    queryFn: ({ signal }) =>
      api.get<ActiveSession[]>("/meeting-session/active", { signal }),
    staleTime: 5000,
    refetchOnWindowFocus: true,
    refetchInterval: visible ? 5000 : false,
  });
}
