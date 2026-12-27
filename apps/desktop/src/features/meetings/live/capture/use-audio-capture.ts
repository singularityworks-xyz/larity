import { Channel, invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AudioStatusSnapshot,
  type AudioStreamingClient,
  parseRawAudioFrame,
} from "./audio-streaming";

interface AudioDevice {
  id: string;
  is_default: boolean;
  name: string;
}

// Tauri owns one capture engine per app. Serialize its native transitions
// across unmounts so a late stop cannot tear down a replacement capture.
let nativeTransition = Promise.resolve();
function changeCapture(change: () => Promise<void>) {
  const result = nativeTransition.then(change);
  nativeTransition = result.catch(() => undefined);
  return result;
}

export function useAudioCapture({
  role,
  sessionId,
  setWarning,
  streamingClient,
}: {
  role: "host" | "participant";
  sessionId: string;
  setWarning: (warning: string) => void;
  streamingClient: AudioStreamingClient;
}) {
  const [isStreamActive, setIsStreamActive] = useState(true);

  const [status, setStatus] = useState<AudioStatusSnapshot | null>(null);
  const [framesReceived, setFramesReceived] = useState(0);
  const [framesSent, setFramesSent] = useState(0);
  const [framesDropped, setFramesDropped] = useState(0);
  const [lastTs, setLastTs] = useState<number>(0);
  // Active raw-audio Channel (P4.1). Created per startCapture; cleared on
  // stop/unmount so a stale channel can never feed a new session.
  const audioChannelRef = useRef<Channel<ArrayBuffer> | null>(null);
  const audioFrameCountsRef = useRef({
    dropped: 0,
    lastTs: 0,
    received: 0,
    sent: 0,
  });
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [micDeviceId, setMicDeviceId] = useState<string | null>(null);
  const [sysDeviceId, setSysDeviceId] = useState<string | null>(null);

  const clearAudioChannel = useCallback(() => {
    audioChannelRef.current = null;
  }, []);

  const refreshStatus = useCallback(async (): Promise<void> => {
    const channel = audioChannelRef.current;
    try {
      const nextStatus = await invoke<AudioStatusSnapshot>(
        "audio_capture_status"
      );
      if (channel !== audioChannelRef.current) {
        return;
      }
      setStatus(nextStatus);
      if (nextStatus.error) {
        setWarning(`System audio unavailable: ${nextStatus.error}`);
      }
      setIsStreamActive(nextStatus?.active ?? false);
    } catch (error) {
      if (channel !== audioChannelRef.current) {
        return;
      }
      setWarning(`Unable to read capture status: ${String(error)}`);
      setIsStreamActive(false);
    }
  }, [setWarning]);

  const startCapture = useCallback(async (): Promise<void> => {
    if (!sessionId || audioChannelRef.current) {
      return;
    }

    const audioChannel = new Channel<ArrayBuffer>();
    try {
      audioChannel.onmessage = (buffer) => {
        if (audioChannelRef.current !== audioChannel) {
          return;
        }
        const frame = parseRawAudioFrame(buffer);
        if (!frame) {
          return;
        }
        const counts = audioFrameCountsRef.current;
        counts.received += 1;
        counts.lastTs = frame.ts;
        streamingClient.handleRawAudioFrame(frame, sessionId);
      };
      audioChannelRef.current = audioChannel;
      await changeCapture(async () => {
        if (audioChannelRef.current !== audioChannel) {
          return;
        }
        streamingClient.beginCapture();
        await invoke("audio_capture_start", {
          sessionId,
          micDeviceId: micDeviceId || null,
          sysDeviceId: sysDeviceId || null,
          role,
          onAudio: audioChannel,
        });
      });
      if (audioChannelRef.current === audioChannel) {
        await refreshStatus();
      }
    } catch (error) {
      if (audioChannelRef.current !== audioChannel) {
        return;
      }
      audioChannelRef.current = null;
      const message = String(error);
      if (!message.includes("already running")) {
        setWarning(`Failed to start capture: ${message}`);
      }
    }
  }, [
    refreshStatus,
    sessionId,
    streamingClient,
    micDeviceId,
    sysDeviceId,
    role,
    setWarning,
  ]);

  const stopCapture = useCallback(async (): Promise<void> => {
    const channel = audioChannelRef.current;
    if (!channel) {
      return;
    }
    try {
      await changeCapture(() => invoke<void>("audio_capture_stop"));
      if (audioChannelRef.current === channel) {
        await refreshStatus();
      }
    } catch (error) {
      const message = String(error);
      if (
        audioChannelRef.current === channel &&
        !message.includes("not running")
      ) {
        setWarning(`Failed to stop capture: ${message}`);
      }
    } finally {
      if (audioChannelRef.current === channel) {
        clearAudioChannel();
      }
    }
  }, [clearAudioChannel, refreshStatus, setWarning]);

  useEffect(() => {
    if (role === "host") {
      invoke<AudioDevice[]>("audio_capture_list_devices")
        .then((list) => setDevices(list))
        .catch((e) => setWarning(`Failed to list devices: ${String(e)}`));
    }
  }, [role, setWarning]);

  const syncFrameMetrics = useCallback(() => {
    const counts = audioFrameCountsRef.current;
    const metrics = streamingClient.getMetrics();
    counts.sent = metrics.framesSent;
    counts.dropped = metrics.framesDropped;
    setFramesReceived(counts.received);
    setFramesSent(counts.sent);
    setFramesDropped(counts.dropped);
    setLastTs(counts.lastTs);
  }, [streamingClient]);

  return {
    clearAudioChannel,
    devices,
    framesDropped,
    framesReceived,
    framesSent,
    isStreamActive,
    lastTs,
    micDeviceId,
    setMicDeviceId,
    setSysDeviceId,
    startCapture,
    status,
    stopCapture,
    syncFrameMetrics,
    sysDeviceId,
  };
}
