import { QueryClient } from "@tanstack/react-query";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});

export function viewerQuery(
  prefix: readonly unknown[],
  user: { id: string; orgId?: string | null } | undefined,
  ready = true
) {
  return {
    queryKey: [...prefix, user?.id, user?.orgId],
    enabled: Boolean(user?.id && ready),
  };
}
