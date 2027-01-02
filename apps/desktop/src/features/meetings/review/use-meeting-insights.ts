import { useQuery } from "@tanstack/react-query";
import { api } from "../../../lib/api";
import { viewerQuery } from "../../../lib/query";
import { useAuthSession } from "../../auth/use-session";
import { retryReview } from "./access";
import type { MeetingInsights } from "./types";

export function useMeetingInsights(meetingId: string) {
  const viewer = useAuthSession().user;
  return useQuery({
    ...viewerQuery(["meeting-insights", meetingId], viewer, Boolean(meetingId)),
    retry: retryReview,
    queryFn: ({ signal }) =>
      api.get<MeetingInsights>(`/meetings/${meetingId}/insights`, { signal }),
    staleTime: 5 * 60 * 1000,
  });
}
