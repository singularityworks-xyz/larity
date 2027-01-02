import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import type { Client, ClientMember } from "./types";

export interface CreateClientInput {
  description?: string;
  industry?: string;
  members?: Array<
    Partial<Pick<ClientMember, "department" | "email" | "phone" | "title">> &
      Pick<ClientMember, "name" | "role">
  >;
  metadata?: { website?: string; notes?: string };
  name: string;
  policies?: {
    name: string;
    description: string;
    ruleType: "CUSTOM";
    severity: "WARNING";
  }[];
  requestId?: string;
  status?: Client["status"];
}

export function useCreateClient() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateClientInput) =>
      api.post<Client & { members?: ClientMember[] }>("/clients", input),
    onSuccess: (client) => {
      cache.setQueryData(["client", client.id], client);
      cache.setQueryData<Client[]>(["clients", "list"], (previous) =>
        previous
          ? [client, ...previous.filter(({ id }) => id !== client.id)]
          : previous
      );
      if (client.members) {
        cache.setQueryData(["client-members", client.id], client.members);
      }
      cache.invalidateQueries({ queryKey: ["clients"] });
    },
  });
}
