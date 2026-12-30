import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { CONTROL_URL } from "../lib/env";

const HTTP_PREFIX = /^http/;

export function useNotifications(userId?: string, token?: string) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!(userId && token)) {
      return;
    }
    const wsControlUrl = CONTROL_URL.replace(HTTP_PREFIX, "ws");

    let ws: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    let stopped = false;
    function connect() {
      if (stopped || !navigator.onLine || ws) {
        return;
      }
      const url = new URL("/api/notifications", wsControlUrl);
      url.searchParams.set("token", token ?? "");
      const socket = new WebSocket(url);
      ws = socket;
      socket.onopen = () => {
        queryClient.invalidateQueries({ queryKey: ["meetings"] });
      };
      socket.onclose = () => {
        ws = undefined;
        if (!stopped) {
          retry = setTimeout(
            connect,
            Math.min(30_000, 1000 * 2 ** Math.min(5, attempts++))
          );
        }
      };
      socket.onmessage = (event) => {
        attempts = 0;
        try {
          const data = JSON.parse(event.data);
          if (data.type === "PRE_MEETING_BRIEF_READY") {
            queryClient.invalidateQueries({
              queryKey: ["meetings", data.meetingId, "brief"],
            });

            if (
              "Notification" in window &&
              Notification.permission === "granted"
            ) {
              new Notification("Meeting Brief Ready", {
                body: data.message || "Your AI pre-meeting brief is ready.",
              });
            }
          }
        } catch {
          console.warn("Invalid notification");
        }
      };
    }
    connect();
    window.addEventListener("online", connect);
    return () => {
      stopped = true;
      window.removeEventListener("online", connect);
      clearTimeout(retry);
      ws?.close();
    };
  }, [queryClient, userId, token]);
}
