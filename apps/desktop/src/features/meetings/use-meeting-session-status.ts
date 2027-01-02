import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { viewerQuery } from "../../lib/query";
import { useAuthSession } from "../auth/use-session";

export interface SessionStatus {
  duration: number;
  meetingId: string;
  sessionId: string;
  startedAt: number;
  status: string;
  utteranceCount: number;
}

export function useMeetingSessionStatus(sessionId: string | undefined) {
  const viewer = useAuthSession().user;
  return useQuery({
    ...viewerQuery(
      ["meeting-session", sessionId, "status"],
      viewer,
      Boolean(sessionId)
    ),
    queryFn: (): Promise<SessionStatus> =>
      api.get<SessionStatus>(`/meeting-session/${sessionId}/status`),
  });
}
