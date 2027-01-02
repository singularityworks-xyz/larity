import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import type { Meeting } from "./use-meetings";

export function meetingHeaderOptions(meetingId: string | undefined) {
  return queryOptions({
    queryKey: ["meetings", meetingId],
    queryFn: ({ signal }): Promise<Meeting> =>
      api.get<Meeting>(`/meetings/${meetingId}?view=header`, { signal }),
    enabled: !!meetingId,
  });
}

export function useMeeting(meetingId: string | undefined) {
  return useQuery(meetingHeaderOptions(meetingId));
}
