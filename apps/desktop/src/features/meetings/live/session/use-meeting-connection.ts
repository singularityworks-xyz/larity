import { type Dispatch, type SetStateAction, useEffect, useRef } from "react";
import { closeOverlayWindow, createOverlayWindow } from "../../overlay/window";
import type { AudioStreamingClient } from "../capture/audio-streaming";

interface UseMeetingConnectionOptions {
  allowNameCustomization: boolean;
  clearAudioChannel: () => void;
  clientDisplayName: string;
  configuredName: string | null;
  meetingDisplayTitle: string;
  meetingStartedAtMs: number;
  onMetricsSync: () => void;
  role: "host" | "participant";
  sessionId: string;
  setWarning: Dispatch<SetStateAction<string>>;
  startCapture: () => Promise<void>;
  stopCapture: () => Promise<void>;
  streamingClient: AudioStreamingClient;
  syncFrameMetrics: () => void;
  userId: string;
}

// The overlay label is shared across navigations. An old close must settle
// before the next create, independently of microphone or socket startup.
let overlay = Promise.resolve();
function updateOverlay(change: () => Promise<void>) {
  overlay = overlay.then(change).catch(() => undefined);
}

export function useMeetingConnection(
  options: UseMeetingConnectionOptions
): void {
  const { sessionId, userId, role, streamingClient } = options;
  const ready =
    !!sessionId &&
    (!options.allowNameCustomization || options.configuredName !== null);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  }, [options]);

  // A normal host socket close ends the meeting. Changes to available
  // devices, labels or callbacks must not tear down a live transport.
  useEffect(() => {
    if (!ready) {
      return;
    }
    const initial = latest.current;
    let mounted = true;
    let started = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    queueMicrotask(() => {
      if (!mounted) {
        return;
      }
      started = true;
      streamingClient.connect(sessionId);
      initial.startCapture().catch(() => undefined);
      updateOverlay(() =>
        mounted
          ? createOverlayWindow({
              sessionId,
              role,
              userId,
              clientName: initial.clientDisplayName,
              meetingTitle: initial.meetingDisplayTitle,
              startedAt: initial.meetingStartedAtMs,
            })
          : Promise.resolve()
      );

      let lastSyncedWarning = streamingClient.getWarning();
      timer = setInterval(() => {
        if (!mounted) {
          return;
        }
        const current = latest.current;
        current.syncFrameMetrics();
        const warning = streamingClient.getWarning();
        if (warning !== lastSyncedWarning) {
          lastSyncedWarning = warning;
          current.setWarning(warning);
        }
        current.onMetricsSync();
      }, 1000);
    });

    return () => {
      mounted = false;
      if (!started) {
        return;
      }
      clearInterval(timer);
      initial.stopCapture().catch(() => undefined);
      initial.clearAudioChannel();
      updateOverlay(closeOverlayWindow);
      streamingClient.disconnect();
    };
  }, [ready, sessionId, userId, role, streamingClient]);
}
