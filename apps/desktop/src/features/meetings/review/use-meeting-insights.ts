import { useQuery } from "@tanstack/react-query";
import { api } from "../../../lib/api";
import type { MeetingInsights } from "./types";

export function useMeetingInsights(meetingId: string) {
  return useQuery({
    queryKey: ["meeting-insights", meetingId],
    queryFn: ({ signal }) =>
      api.get<MeetingInsights>(`/meetings/${meetingId}/insights`, { signal }),
    staleTime: 5 * 60 * 1000,
    enabled: Boolean(meetingId),
  });
}
