import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useEffectEvent,
} from "react";
import { closeOverlayWindow, createOverlayWindow } from "../../overlay/window";
import type { AudioStreamingClient } from "../capture/audio-streaming";

interface UseMeetingConnectionOptions {
  allowNameCustomization: boolean;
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

export function useMeetingConnection({
  allowNameCustomization,
  clientDisplayName,
  configuredName,
  meetingDisplayTitle,
  meetingStartedAtMs,
  onMetricsSync,
  role,
  sessionId,
  setWarning,
  startCapture,
  stopCapture,
  streamingClient,
  syncFrameMetrics,
  userId,
}: UseMeetingConnectionOptions) {
  const ready =
    !allowNameCustomization || configuredName !== null ? sessionId : null;
  const openOverlay = useCallback(() => {
    createOverlayWindow({
      sessionId,
      role,
      clientName: clientDisplayName,
      meetingTitle: meetingDisplayTitle,
      startedAt: meetingStartedAtMs,
      userId,
    }).catch(() => setWarning("Could not open the meeting overlay."));
  }, [
    clientDisplayName,
    meetingDisplayTitle,
    meetingStartedAtMs,
    role,
    sessionId,
    setWarning,
    userId,
  ]);
  const begin = useEffectEvent(() => {
    startCapture().catch((error) => setWarning(String(error)));
    openOverlay();
  });
  useEffect(() => {
    if (!ready) {
      return;
    }
    let mounted = true;
    let started = false;
    // Avoid opening recording devices for a transient StrictMode mount.
    queueMicrotask(() => {
      if (mounted) {
        started = true;
        begin();
      }
    });
    let lastSyncedWarning = streamingClient.getWarning();
    const metricsSyncInterval = setInterval(() => {
      if (!mounted) {
        return;
      }
      syncFrameMetrics();
      const clientWarning = streamingClient.getWarning();
      if (clientWarning !== lastSyncedWarning) {
        lastSyncedWarning = clientWarning;
        setWarning(clientWarning);
      }
      onMetricsSync();
    }, 1000);

    return () => {
      mounted = false;
      clearInterval(metricsSyncInterval);
      if (!started) {
        return;
      }
      closeOverlayWindow().catch(() => undefined);
      stopCapture()
        .catch(() => undefined)
        .finally(() => streamingClient.disconnect());
    };
  }, [
    ready,
    streamingClient,
    stopCapture,
    syncFrameMetrics,
    onMetricsSync,
    setWarning,
  ]);
  return openOverlay;
}
