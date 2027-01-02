import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../../lib/api";

type ISODateString = string;

interface CreateMeetingParticipantInput {
  attendedAt?: ISODateString;
  clientMemberId?: string;
  externalEmail?: string;
  externalName?: string;
  meetingId: string;
  role?: string;
  userId?: string;
}

export function useCreateMeetingParticipant() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CreateMeetingParticipantInput) =>
      api.post(`/meetings/${input.meetingId}/participants`, {
        clientMemberId: input.clientMemberId,
        userId: input.userId,
        externalName: input.externalName,
        externalEmail: input.externalEmail,
        role: input.role,
        attendedAt: input.attendedAt,
      }),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({
        queryKey: ["meetings", variables.meetingId, "participants"],
      });
    },
  });
}
