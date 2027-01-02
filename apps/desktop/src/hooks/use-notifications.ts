import { useQueryClient } from "@tanstack/react-query";
import { Channel, invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { CONTROL_URL } from "../lib/env";

interface Update {
  meetingId?: string;
  message?: string;
  type: string;
}

export function useNotifications(userId?: string, token?: string) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!(userId && token)) {
      return;
    }
    let active = true;
    const owner = crypto.randomUUID();
    const events = new Channel<Update>();
    events.onmessage = (data) => {
      if (!active) {
        return;
      }
      if (data.type === "connected") {
        queryClient.invalidateQueries({ queryKey: ["meetings"] });
        return;
      }
      if (data.type !== "PRE_MEETING_BRIEF_READY" || !data.meetingId) {
        return;
      }
      queryClient.invalidateQueries({
        queryKey: ["meetings", data.meetingId, "brief"],
      });
      if ("Notification" in window && Notification.permission === "granted") {
        new Notification("Meeting Brief Ready", {
          body: data.message || "Your AI pre-meeting brief is ready.",
        });
      }
    };
    const start = invoke("notifications_start", {
      owner,
      origin: CONTROL_URL,
      token,
      events,
    });
    start.catch(() => console.warn("Notifications unavailable"));
    return () => {
      active = false;
      start
        .then(() => invoke("notifications_stop", { owner }))
        .catch(() => undefined);
    };
  }, [userId, token, queryClient]);
}
