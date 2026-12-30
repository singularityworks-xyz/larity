import { emitTo, listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent } from "react";
import type { MeetingAlert } from "../alerts/types";
import type { LiveParticipant } from "../live/types";

export interface OverlaySnapshot {
  alerts: MeetingAlert[];
  commitmentIds: string[];
  constraintCount: number;
  participants: LiveParticipant[];
  sessionId: string;
  topic: string | null;
}
export function useOverlaySnapshot(
  sessionId: string,
  read: () => OverlaySnapshot
) {
  const current = useEffectEvent(read);
  useEffect(() => {
    let active = true;
    const release = listen<string>("overlay:ready", (event) => {
      if (active && event.payload === sessionId) {
        emitTo("meeting-overlay", "overlay:snapshot", current()).catch(
          () => undefined
        );
      }
    });
    return () => {
      active = false;
      release.then((fn) => fn()).catch(() => undefined);
    };
  }, [sessionId]);
}
