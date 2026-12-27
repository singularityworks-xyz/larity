import { useQuery } from "@tanstack/react-query";
import { api } from "../../../lib/api";
import { viewerQuery } from "../../../lib/query";
import { useAuthSession } from "../../auth/use-session";
import type { MeetingTranscript } from "./types";

export function useMeetingTranscript(meetingId: string) {
  const viewer = useAuthSession().user;
  return useQuery({
    ...viewerQuery(
      ["meeting-transcript", meetingId],
      viewer,
      Boolean(meetingId)
    ),
    queryFn: () =>
      api.get<MeetingTranscript>(`/meetings/${meetingId}/transcript`),
    staleTime: 10 * 60 * 1000,
    retry: (failureCount, error) => {
      if (error && typeof error === "object" && "status" in error) {
        const err = error as { status: number };
        if (err.status === 404) {
          return false;
        }
      }
      return failureCount < 2;
    },
  });
}
