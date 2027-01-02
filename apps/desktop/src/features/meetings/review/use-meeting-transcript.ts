import type {
  TranscriptReviewPage,
  TranscriptReviewSlice,
} from "@larity/contracts/transcript";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../../lib/api";
import { viewerQuery } from "../../../lib/query";
import { useAuthSession } from "../../auth/use-session";
import { retryReview } from "./access";

export const transcriptBlockSize = 50;

type PageParams = Record<string, string | number | undefined>;

export function transcriptPage(
  meetingId: string,
  params: PageParams & { count: "omit" },
  signal?: AbortSignal
): Promise<TranscriptReviewSlice>;
export function transcriptPage(
  meetingId: string,
  params: PageParams & { count?: undefined },
  signal?: AbortSignal
): Promise<TranscriptReviewPage>;
export function transcriptPage(
  meetingId: string,
  params: PageParams,
  signal?: AbortSignal
) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      search.set(key, String(value));
    }
  }
  return api.get<TranscriptReviewSlice>(
    `/meetings/${meetingId}/transcript-review?${search}`,
    { signal }
  );
}

export function useMeetingTranscript(meetingId: string) {
  const viewer = useAuthSession().user;
  return useQuery({
    ...viewerQuery(
      ["meeting-transcript", meetingId],
      viewer,
      Boolean(meetingId)
    ),
    queryFn: ({ signal }) => transcriptPage(meetingId, {}, signal),
    staleTime: 10 * 60 * 1000,
    retry: retryReview,
  });
}
