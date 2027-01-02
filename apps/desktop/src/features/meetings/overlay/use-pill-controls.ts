import { invoke, isTauri } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { AudioSources } from "../live/capture/use-audio-capture";

export interface PillControls {
  alertsMuted: boolean;
  busy: boolean;
  confirming: boolean;
  hidden: boolean;
  isHost: boolean;
  micOff: boolean;
  sessionId: string;
}
export interface PillAction {
  action: "dismiss" | "mic" | "end" | "alerts";
  sessionId: string;
}

export function usePillControls({
  sessionId,
  isHost,
  sources,
  changeSources,
  confirming,
  alertsMuted,
  onToggleAlerts,
  busy,
  onEnd,
}: {
  sessionId: string;
  isHost: boolean;
  sources: AudioSources;
  changeSources: (sources: AudioSources) => void;
  alertsMuted: boolean;
  onToggleAlerts: () => void;
  confirming: boolean;
  busy: boolean;
  onEnd: () => void;
}) {
  const [hidden, setHidden] = useState(false);
  const lastMic = useRef("");
  const micOff = sources.mic === null;
  const publish = useEffectEvent(() => {
    const controls: PillControls = {
      sessionId,
      isHost,
      hidden,
      micOff,
      busy,
      confirming,
      alertsMuted,
    };
    emitTo("meeting-overlay", "island:controls", controls).catch(
      () => undefined
    );
  });
  const handle = useEffectEvent((command: PillAction) => {
    if (command.sessionId !== sessionId || hidden || confirming) {
      return;
    }
    switch (command.action) {
      case "dismiss":
        setHidden(true);
        break;
      case "alerts":
        onToggleAlerts();
        break;
      case "end":
        onEnd();
        invoke("focus_meeting_panel").catch(() => undefined);
        break;
      case "mic":
        if (busy) {
          return;
        }
        if (sources.mic !== null) {
          lastMic.current = sources.mic;
        }
        changeSources({
          mic: micOff ? lastMic.current : null,
          system: isHost ? sources.system : null,
        });
        break;
      default:
        break;
    }
  });
  useEffect(() => {
    if (!isTauri()) {
      return;
    }
    const releases = [
      listen<PillAction>("island:action", (e) => handle(e.payload)),
      listen<string>("overlay:ready", (e) => {
        if (e.payload === sessionId) {
          publish();
        }
      }),
    ];
    return () => {
      for (const release of releases) {
        release.then((fn) => fn()).catch(() => undefined);
      }
    };
  }, [sessionId]);
  useEffect(() => {
    if (!isTauri()) {
      return;
    }
    const controls: PillControls = {
      sessionId,
      isHost,
      hidden,
      micOff,
      busy,
      confirming,
      alertsMuted,
    };
    emitTo("meeting-overlay", "island:controls", controls).catch(
      () => undefined
    );
  }, [sessionId, isHost, hidden, micOff, busy, confirming, alertsMuted]);
  return hidden
    ? () => {
        if (alertsMuted) {
          onToggleAlerts();
        }
        setHidden(false);
      }
    : undefined;
}
