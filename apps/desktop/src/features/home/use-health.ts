import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { CONTROL_URL } from "../../lib/env";
import { requestDeadline } from "../../lib/request-deadline";
import type { AudioDevice } from "../meetings/live/capture/use-audio-capture";

export interface HealthState {
  audioDeviceAvailable: boolean;
  lastSync: Date | null;
  serverOnline: boolean;
}

export function useHealth(): HealthState {
  const [state, setState] = useState<HealthState>({
    serverOnline: false,
    audioDeviceAvailable: false,
    lastSync: null,
  });

  useEffect(() => {
    let audioInterval: ReturnType<typeof setInterval> | undefined;
    let serverInterval: ReturnType<typeof setInterval> | undefined;

    async function checkServer() {
      const deadline = requestDeadline(8000);
      try {
        const res = await fetch(`${CONTROL_URL}/health`, {
          signal: deadline.signal,
        });
        if (!res.ok) {
          throw new Error(`Server returned ${res.status}`);
        }
        const now = new Date();
        setState((prev) => ({
          ...prev,
          serverOnline: true,
          lastSync: now,
        }));
      } catch {
        setState((prev) =>
          prev.serverOnline ? { ...prev, serverOnline: false } : prev
        );
      } finally {
        deadline.dispose();
      }
    }

    async function checkAudio() {
      try {
        const devices = await invoke<AudioDevice[]>(
          "audio_capture_list_devices"
        );
        const available = devices.length > 0;
        setState((prev) =>
          prev.audioDeviceAvailable === available
            ? prev
            : { ...prev, audioDeviceAvailable: available }
        );
      } catch {
        setState((prev) =>
          prev.audioDeviceAvailable
            ? { ...prev, audioDeviceAvailable: false }
            : prev
        );
      }
    }

    let checking = false;
    async function poll(server: boolean) {
      if (document.hidden || checking) {
        return;
      }
      checking = true;
      try {
        await Promise.all([checkAudio(), server && checkServer()]);
      } finally {
        checking = false;
      }
    }
    const resume = () => poll(true);
    resume();
    document.addEventListener("visibilitychange", resume);
    serverInterval = setInterval(resume, 30_000);
    audioInterval = setInterval(() => poll(false), 10_000);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      clearInterval(serverInterval);
      clearInterval(audioInterval);
    };
  }, []);

  return state;
}
