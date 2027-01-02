import { emitTo, listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent } from "react";
import type { MeetingAlert } from "../alerts/types";
import type { LiveParticipant } from "../live/types";

export interface OverlaySnapshot {
  alerts: MeetingAlert[];
  captureActive: boolean;
  commitmentIds: string[];
  constraintCount: number;
  dismissed?: MeetingAlert[];
  participants: LiveParticipant[];
  sessionId: string;
  topic: string | null;
}
export function useOverlaySnapshot(
  sessionId: string,
  active: boolean,
  read: () => OverlaySnapshot
) {
  const current = useEffectEvent(read);

  useEffect(() => {
    emitTo("meeting-overlay", "island:capture", active).catch(() => undefined);
  }, [active]);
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
