import type { TranscriptReviewPage } from "@larity/contracts/transcript";
import { useQuery } from "@tanstack/react-query";
import { ApiError, api } from "../../../lib/api";

export const transcriptBlockSize = 50;

export function transcriptPage(
  meetingId: string,
  params: Record<string, string | number | undefined>,
  signal?: AbortSignal
) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      search.set(key, String(value));
    }
  }
  return api.get<TranscriptReviewPage>(
    `/meetings/${meetingId}/transcript-review?${search}`,
    { signal }
  );
}

export function useMeetingTranscript(meetingId: string) {
  return useQuery({
    queryKey: ["meeting-transcript", meetingId],
    queryFn: ({ signal }) => transcriptPage(meetingId, {}, signal),
    staleTime: 10 * 60 * 1000,
    enabled: Boolean(meetingId),
    retry: (count, error) =>
      count < 1 && !(error instanceof ApiError && error.status === 404),
  });
}
