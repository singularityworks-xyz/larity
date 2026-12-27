import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { viewerQuery } from "../../lib/query";
import { useAuthSession } from "../auth/use-session";

export interface MeetingBrief {
  commitments: {
    mine: Array<{ id: string; text: string; status: string }>;
    theirs: Array<{ id: string; text: string; status: string }>;
  };
  landmines: Array<{ id: string; text: string; category: string }>;
  meetingId: string;
  sentiment: string;
  suggestedAgenda: string[];
  tldr: string;
}

export function useMeetingBrief(meetingId: string | undefined) {
  const viewer = useAuthSession().user;
  return useQuery({
    ...viewerQuery(
      ["meetings", meetingId, "brief"],
      viewer,
      Boolean(meetingId)
    ),
    queryFn: (): Promise<MeetingBrief> =>
      api.get<MeetingBrief>(`/meetings/${meetingId}/brief`),
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    retry: 1,
  });
}
