import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { viewerQuery } from "../../lib/query";
import { useAuthSession } from "../auth/use-session";
import type { Meeting } from "./use-meetings";

export function meetingHeaderOptions(
  meetingId: string | undefined,
  viewer?: ReturnType<typeof useAuthSession>["user"]
) {
  return queryOptions({
    ...viewerQuery(["meetings", meetingId], viewer, Boolean(meetingId)),
    queryFn: ({ signal }): Promise<Meeting> =>
      api.get<Meeting>(`/meetings/${meetingId}?view=header`, { signal }),
  });
}

export function useMeeting(meetingId: string | undefined) {
  return useQuery(meetingHeaderOptions(meetingId, useAuthSession().user));
}
