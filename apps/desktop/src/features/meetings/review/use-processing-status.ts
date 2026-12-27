import { useQuery } from "@tanstack/react-query";
import { api } from "../../../lib/api";
import { viewerQuery } from "../../../lib/query";
import { useAuthSession } from "../../auth/use-session";
import { retryReview, reviewRefresh } from "./access";
import type { ProcessingStatus } from "./types";

export function useProcessingStatus(meetingId: string) {
  const viewer = useAuthSession().user;
  return useQuery({
    ...viewerQuery(
      ["processing-status", meetingId],
      viewer,
      Boolean(meetingId)
    ),
    queryFn: () =>
      api.get<ProcessingStatus>(`/meetings/${meetingId}/processing-status`),
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: retryReview,
    refetchInterval: (query) =>
      reviewRefresh(isProcessingSettled(query.state.data), query.state.error),
  });
}

export function isProcessingSettled(
  status: ProcessingStatus | undefined
): boolean {
  if (!status) {
    return false;
  }
  const { transcribe, summary } = status.steps;
  const settled = (s: string | null) =>
    s === "done" || s === "failed" || s === null;
  return settled(transcribe) && settled(summary);
}

export function isProcessingComplete(
  status: ProcessingStatus | undefined
): boolean {
  if (!status) {
    return false;
  }
  return status.steps.transcribe === "done" && status.steps.summary === "done";
}

export function isProcessingInProgress(
  status: ProcessingStatus | undefined
): boolean {
  if (!status) {
    return false;
  }
  const { transcribe, summary } = status.steps;
  return (
    transcribe === "processing" ||
    transcribe === "queued" ||
    summary === "processing" ||
    summary === "queued"
  );
}
