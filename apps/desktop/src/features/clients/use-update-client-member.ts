import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import type { ClientMember } from "./types";

interface UpdateClientMemberInput {
  clientId: string;
  data: Partial<
    Pick<
      ClientMember,
      | "name"
      | "email"
      | "image"
      | "role"
      | "phone"
      | "title"
      | "department"
      | "notes"
      | "persona"
    >
  >;
  memberId: string;
}

export function useUpdateClientMember() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      memberId,
      data,
    }: UpdateClientMemberInput): Promise<ClientMember> =>
      api.patch<ClientMember>(`/clients/members/${memberId}`, data),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({
        queryKey: ["client-members", variables.clientId],
      });
    },
  });
}
