import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useWindowVisible } from "../../lib/use-window-visible";
import type { HomeData } from "./types";

export function useHome(enabled = true) {
  const visible = useWindowVisible();
  return useQuery({
    enabled,
    queryKey: ["home"],
    queryFn: ({ signal }) => api.get<HomeData>("/home", { signal }),
    refetchOnWindowFocus: true,
    refetchInterval: visible ? 30_000 : false,
  });
}
