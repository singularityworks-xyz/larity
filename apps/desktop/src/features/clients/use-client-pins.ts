import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useAuthSession } from "../auth/use-session";

export function useClientPins() {
  const { user } = useAuthSession();
  const cache = useQueryClient();
  const queryKey = ["clients", "pins", user?.id, user?.orgId];
  const pins = useQuery({
    queryKey,
    enabled: !!user?.id,
    queryFn: ({ signal }) => api.get<string[]>("/clients/pins", { signal }),
  });
  const update = useMutation({
    mutationFn: ({ id, pinned }: { id: string; pinned: boolean }) =>
      api.post<{ pinned: boolean }>(`/clients/${id}/pin`, { pinned }),
    onSuccess: ({ pinned }, { id }) =>
      cache.setQueryData<string[]>(queryKey, (previous) => {
        const saved = previous?.filter((value) => value !== id) ?? [];
        return pinned ? [...saved, id] : saved;
      }),
  });
  return { pins, update };
}
