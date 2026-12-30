import { Channel, invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AudioStatusSnapshot,
  type AudioStreamingClient,
  parseRawAudioFrame,
} from "./audio-streaming";

export interface AudioDevice {
  id: string;
  is_default: boolean;
  name: string;
}

export function useAudioCapture({
  initialOutput,
  role,
  sessionId,
  setWarning,
  streamingClient,
}: {
  initialOutput?: string;
  role: "host" | "participant";
  sessionId: string;
  setWarning: (warning: string) => void;
  streamingClient: AudioStreamingClient;
}) {
  const [isStreamActive, setIsStreamActive] = useState(false);

  const [status, setStatus] = useState<AudioStatusSnapshot | null>(null);
  const [framesReceived, setFramesReceived] = useState(0);
  const [framesSent, setFramesSent] = useState(0);
  const [framesDropped, setFramesDropped] = useState(0);
  const [lastTs, setLastTs] = useState<number>(0);
  // Active raw-audio Channel (P4.1). Created per startCapture; cleared on
  // stop/unmount so a stale channel can never feed a new session.
  const audioChannelRef = useRef<{
    owner: string;
    received: number;
    started: Promise<void>;
  } | null>(null);
  const stopping = useRef<Promise<void> | null>(null);
  const audioFrameCountsRef = useRef({
    dropped: 0,
    lastTs: 0,
    received: 0,
    sent: 0,
  });
  const [outputs, setOutputs] = useState<AudioDevice[]>([]);
  const [sysDeviceId, setSysDeviceId] = useState(initialOutput ?? "");
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [micDeviceId, setMicDeviceId] = useState<string | null>(null);

  const refreshStatus = useCallback(async (): Promise<void> => {
    try {
      const nextStatus = await invoke<AudioStatusSnapshot>(
        "audio_capture_status"
      );
      setStatus(nextStatus);

      setIsStreamActive(nextStatus?.active ?? false);
    } catch (error) {
      setWarning(`Unable to read capture status: ${String(error)}`);
      setIsStreamActive(false);
    }
  }, [setWarning]);

  const startCapture = useCallback(async (): Promise<void> => {
    if (stopping.current) {
      await stopping.current;
    }
    if (!sessionId || audioChannelRef.current) {
      return;
    }

    const audioChannel = new Channel<ArrayBuffer>();
    const current = {
      owner: crypto.randomUUID(),
      received: 0,
      started: Promise.resolve(),
    };
    try {
      streamingClient.connect(sessionId);
      audioChannel.onmessage = (buffer) => {
        if (audioChannelRef.current !== current) {
          return;
        }
        const frame = parseRawAudioFrame(buffer);
        if (!frame) {
          return;
        }
        current.received += 1;
        const counts = audioFrameCountsRef.current;
        counts.received += 1;
        counts.lastTs = frame.ts;
        streamingClient.handleRawAudioFrame(frame, sessionId);
      };
      streamingClient.beginCapture();
      audioChannelRef.current = current;
      current.started = invoke<void>("audio_capture_start", {
        owner: current.owner,
        sysDeviceId: sysDeviceId || null,
        micDeviceId: micDeviceId || null,
        role,
        onAudio: audioChannel,
      });
      await current.started;
      await refreshStatus();
    } catch (error) {
      if (audioChannelRef.current === current) {
        audioChannelRef.current = null;
      }
      if (role === "host") {
        streamingClient.markIncomplete();
      }
      const message = String(error);
      setWarning(`Failed to start capture: ${message}`);
    }
  }, [
    refreshStatus,
    sessionId,
    streamingClient,
    sysDeviceId,
    micDeviceId,
    role,
    setWarning,
  ]);

  const stopCapture = useCallback((): Promise<void> => {
    if (stopping.current) {
      return stopping.current;
    }
    const current = audioChannelRef.current;
    if (!current) {
      return Promise.resolve();
    }
    const finish = async () => {
      try {
        await current.started;
        const { sent, incomplete } = await invoke<{
          sent: number;
          incomplete: boolean;
        }>("audio_capture_stop", {
          owner: current.owner,
        });
        if (incomplete) {
          streamingClient.markIncomplete();
          setWarning("Audio was interrupted. Recording may contain gaps.");
        }
        // The stop response and IPC channel can arrive in either order.
        const deadline = performance.now() + 3000;
        while (current.received < sent && performance.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        if (current.received !== sent) {
          throw new Error("Audio delivery incomplete");
        }
      } catch (error) {
        streamingClient.markIncomplete();
        setWarning(`Failed to finish capture: ${String(error)}`);
        throw error;
      } finally {
        if (audioChannelRef.current === current) {
          audioChannelRef.current = null;
        }
        await refreshStatus();
        stopping.current = null;
      }
    };
    stopping.current = finish();
    return stopping.current;
  }, [refreshStatus, setWarning, streamingClient]);

  useEffect(() => {
    if (role === "host") {
      if (navigator.platform.startsWith("Win")) {
        invoke<AudioDevice[]>("audio_capture_list_devices", { outputs: true })
          .then(setOutputs)
          .catch((e) => setWarning(`Failed to list outputs: ${String(e)}`));
      }
      invoke<AudioDevice[]>("audio_capture_list_devices")
        .then((list) => setDevices(list))
        .catch((e) => setWarning(`Failed to list devices: ${String(e)}`));
    }
  }, [role, setWarning]);

  useEffect(() => {
    if (!status?.active) {
      return;
    }
    const timer = window.setInterval(() => refreshStatus(), 3000);
    return () => window.clearInterval(timer);
  }, [status?.active, refreshStatus]);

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
    outputs,
    setSysDeviceId,
    devices,
    framesDropped,
    framesReceived,
    framesSent,
    isStreamActive,
    lastTs,
    sysDeviceId,
    micDeviceId,
    refreshStatus,
    setMicDeviceId,
    startCapture,
    status,
    stopCapture,
    syncFrameMetrics,
  };
}
