import { Channel, invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AudioStatusSnapshot,
  type AudioStreamingClient,
  parseRawAudioFrame,
} from "./audio-streaming";

import type { CaptureSample } from "./capture-meter";

const OUTPUT_PICKER_PLATFORM = /^(Win|Mac)/;
export interface AudioDevice {
  id: string;
  is_default: boolean;
  name: string;
}

export function captureRole(
  role: "host" | "participant",
  microphone: boolean,
  systemAudio: boolean
) {
  if (role === "participant") {
    return role;
  }
  if (!(microphone || systemAudio)) {
    throw new Error("Choose an audio source");
  }
  if (!microphone) {
    return "host-system";
  }
  return systemAudio ? "host" : "host-mic";
}

export function useAudioCapture({
  initialOutput,
  initialInput,
  microphone = true,
  systemAudio = true,
  role,
  sessionId,
  setWarning,
  streamingClient,
}: {
  initialOutput?: string;
  initialInput?: string;
  microphone?: boolean;
  systemAudio?: boolean;
  role: "host" | "participant";
  sessionId: string;
  setWarning: (warning: string) => void;
  streamingClient: AudioStreamingClient;
}) {
  const [isStreamActive, setIsStreamActive] = useState(false);

  const [status, setStatus] = useState<AudioStatusSnapshot | null>(null);
  const [framesReceived, setFramesReceived] = useState(0);
  const [upload, setUpload] = useState(() => streamingClient.getMetrics());
  const [lastTs, setLastTs] = useState<number>(0);
  // Active raw-audio Channel (P4.1). Created per startCapture; cleared on
  // stop/unmount so a stale channel can never feed a new session.
  const audioChannelRef = useRef<{
    owner: string;
    received: number;
    started: Promise<void>;
  } | null>(null);
  const levels = useRef<[CaptureSample | null, CaptureSample | null]>([
    null,
    null,
  ]);
  const stopping = useRef<Promise<void> | null>(null);
  const audioFrameCountsRef = useRef({
    lastTs: 0,
    received: 0,
  });
  const [outputs, setOutputs] = useState<AudioDevice[]>([]);
  const [sysDeviceId, setSysDeviceId] = useState(initialOutput ?? "");
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [micDeviceId, setMicDeviceId] = useState<string | null>(
    initialInput || null
  );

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
        const receivedAt = performance.now();
        const prior = levels.current[frame.tag];
        if (!prior || receivedAt - prior.receivedAt >= 80) {
          const samples = new DataView(
            frame.samples.buffer,
            frame.samples.byteOffset,
            frame.samples.byteLength
          );
          let peak = 0;
          for (let offset = 0; offset + 1 < samples.byteLength; offset += 16) {
            peak = Math.max(peak, Math.abs(samples.getInt16(offset, true)));
          }
          levels.current[frame.tag === 0 ? 0 : 1] = {
            receivedAt,
            level: Math.min(1, peak / 16_384),
          };
        }
        streamingClient.handleRawAudioFrame(frame, sessionId);
      };
      streamingClient.beginCapture();
      audioChannelRef.current = current;
      current.started = invoke<void>("audio_capture_start", {
        owner: current.owner,
        sysDeviceId: sysDeviceId || null,
        micDeviceId: micDeviceId || null,
        role: captureRole(role, microphone, systemAudio),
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
    microphone,
    systemAudio,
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

  const [refreshingDevices, setRefreshingDevices] = useState(false);
  const listing = useRef(false);
  const refreshDevices = useCallback(async () => {
    if (role !== "host" || listing.current) {
      return;
    }
    listing.current = true;
    setRefreshingDevices(true);
    try {
      const inputs = invoke<AudioDevice[]>("audio_capture_list_devices")
        .then(setDevices)
        .catch((e) => setWarning(`Failed to list devices: ${String(e)}`));
      const outputsTask = OUTPUT_PICKER_PLATFORM.test(navigator.platform)
        ? invoke<AudioDevice[]>("audio_capture_list_devices", { outputs: true })
            .then(setOutputs)
            .catch((e) => setWarning(`Failed to list outputs: ${String(e)}`))
        : undefined;
      await Promise.all([inputs, outputsTask]);
    } finally {
      listing.current = false;
      setRefreshingDevices(false);
    }
  }, [role, setWarning]);

  useEffect(() => {
    refreshDevices();
  }, [refreshDevices]);

  useEffect(() => {
    if (!status?.active) {
      return;
    }
    const timer = window.setInterval(() => refreshStatus(), 3000);
    return () => window.clearInterval(timer);
  }, [status?.active, refreshStatus]);

  const syncFrameMetrics = useCallback(() => {
    const counts = audioFrameCountsRef.current;
    setUpload(streamingClient.getMetrics());
    setFramesReceived(counts.received);
    setLastTs(counts.lastTs);
  }, [streamingClient]);

  return {
    levels,
    outputs,
    refreshingDevices,
    refreshDevices,
    setSysDeviceId,
    devices,
    upload,
    framesReceived,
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
