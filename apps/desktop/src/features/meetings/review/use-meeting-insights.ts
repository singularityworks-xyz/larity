import { useQuery } from "@tanstack/react-query";
import { api } from "../../../lib/api";
import { useAuthSession } from "../../auth/use-session";
import type { MeetingInsights } from "./types";

export function useMeetingInsights(meetingId: string) {
  const userId = useAuthSession().user?.id;
  return useQuery({
    queryKey: ["meeting-insights", meetingId, userId],
    queryFn: () => api.get<MeetingInsights>(`/meetings/${meetingId}/insights`),
    staleTime: 5 * 60 * 1000,
    enabled: Boolean(meetingId && userId),
  });
}
