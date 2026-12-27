import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { viewerQuery } from "../../lib/query";
import { useAuthSession } from "../auth/use-session";
import type { Meeting } from "./use-meetings";

export function useMeeting(meetingId: string | undefined) {
  const viewer = useAuthSession().user;
  return useQuery({
    ...viewerQuery(["meetings", meetingId], viewer, Boolean(meetingId)),
    queryFn: (): Promise<Meeting> => api.get<Meeting>(`/meetings/${meetingId}`),
  });
}
