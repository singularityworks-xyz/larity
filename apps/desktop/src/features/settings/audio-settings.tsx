import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { Mic } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { VadManager } from "../meetings/live/capture/vad";
import { settingsAction, settingsPrimary } from "./settings-styles";

type CorrelationState = "TEAM MEMBER" | "EXTERNAL";
type VadDebugEventType = "speech_start" | "speech_end";

interface VadDebugEvent {
  id: string;
  ts: number;
  type: VadDebugEventType;
}

const TEAM_MEMBER_STATE: CorrelationState = "TEAM MEMBER";
const EXTERNAL_STATE: CorrelationState = "EXTERNAL";

function formatTimestamp(ts: number | null): string {
  if (!ts) {
    return "Never";
  }
  return new Date(ts).toLocaleTimeString();
}

function getAmplitudeColor(rms: number): string {
  if (rms > 0.8) {
    return "var(--color-danger-fg)";
  }
  if (rms > 0.5) {
    return "var(--color-warning-fg)";
  }
  return "var(--color-success-fg)";
}

interface MicLevelController {
  push: (rms: number) => void;
  reset: () => void;
}

const MicLevelBar = memo(function MicLevelBar({
  controllerRef,
}: {
  controllerRef: React.MutableRefObject<MicLevelController | null>;
}) {
  const [amplitude, setAmplitude] = useState(0);
  const rafRef = useRef<number | null>(null);
  const pendingRef = useRef(0);

  useEffect(() => {
    const push = (rms: number) => {
      pendingRef.current = rms;
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          setAmplitude(pendingRef.current);
        });
      }
    };
    const reset = () => {
      pendingRef.current = 0;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setAmplitude(0);
    };
    controllerRef.current = { push, reset };
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
      if (controllerRef.current?.push === push) {
        controllerRef.current = null;
      }
    };
  }, [controllerRef]);

  const clamped = Math.min(amplitude, 1);
  const percentLabel = (amplitude * 100).toFixed(0);

  return (
    <div className="mt-4">
      <div className="mb-1 flex items-center justify-between">
        <span className="font-semibold text-[10px] text-fg-subtle uppercase tracking-wider">
          Mic Level
        </span>
        <span className="font-mono text-[10px] text-fg-muted">
          {percentLabel}%
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-border-subtle">
        <div
          className="h-full rounded-full transition-all duration-75"
          style={{
            transform: `scaleX(${clamped})`,
            transformOrigin: "left",
            backgroundColor: getAmplitudeColor(amplitude),
          }}
        />
      </div>
    </div>
  );
});

export function AudioSettings() {
  const vadManager = useMemo(() => new VadManager(), []);
  const testOwner = useRef<string | null>(null);
  const [systemCheck, setSystemCheck] = useState("");
  const [isCheckingSystem, setIsCheckingSystem] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [speechDetected, setSpeechDetected] = useState(false);
  const [lastSpeechStartTs, setLastSpeechStartTs] = useState<number | null>(
    null
  );
  const [lastSpeechEndTs, setLastSpeechEndTs] = useState<number | null>(null);
  const amplitudeControllerRef = useRef<MicLevelController | null>(null);

  const [events, setEvents] = useState<VadDebugEvent[]>([]);
  const [warning, setWarning] = useState("");

  const [audioDeviceCount, setAudioDeviceCount] = useState<number | null>(null);

  const formattedEvents = useMemo(
    () =>
      events.map((event) => ({
        ...event,
        timeLabel: new Date(event.ts).toLocaleTimeString(),
      })),
    [events]
  );

  const releaseTest = useCallback(() => {
    const owner = testOwner.current;
    if (!owner) {
      return;
    }
    testOwner.current = null;
    vadManager.destroy();
    invoke("audio_capture_stop", { owner }).catch(() =>
      setWarning("Could not release microphone test")
    );
  }, [vadManager]);
  useEffect(() => releaseTest, [releaseTest]);

  const correlationState: CorrelationState = speechDetected
    ? TEAM_MEMBER_STATE
    : EXTERNAL_STATE;

  async function startVADTest() {
    if (testOwner.current) {
      return;
    }
    const owner = crypto.randomUUID();
    testOwner.current = owner;
    setWarning("");
    setIsStarting(true);
    try {
      const devices = await invoke<unknown[]>("audio_capture_list_devices");
      if (testOwner.current !== owner) {
        return;
      }
      setAudioDeviceCount(devices.length);
      const audioChannel = new Channel<ArrayBuffer>();
      await invoke("audio_capture_start", {
        owner,
        micDeviceId: null,
        role: "participant",
        onAudio: audioChannel,
      });
      if (testOwner.current !== owner) {
        await invoke("audio_capture_stop", { owner });
        return;
      }
      await vadManager.start({
        onSpeechStart: () => {
          if (testOwner.current !== owner) {
            return;
          }
          const now = Date.now();
          setLastSpeechStartTs(now);
          setSpeechDetected(true);
          setEvents((prev) =>
            [
              {
                id: `speech_start_${now}`,
                type: "speech_start" as const,
                ts: now,
              },
              ...prev,
            ].slice(0, 30)
          );
        },
        onSpeechEnd: () => {
          if (testOwner.current !== owner) {
            return;
          }
          const now = Date.now();
          setLastSpeechEndTs(now);
          setLastSpeechStartTs(null);
          setSpeechDetected(false);
          amplitudeControllerRef.current?.reset();
          setEvents((prev) =>
            [
              { id: `speech_end_${now}`, type: "speech_end" as const, ts: now },
              ...prev,
            ].slice(0, 30)
          );
        },
        onAmplitude: (rms: number) => {
          if (testOwner.current !== owner) {
            return;
          }
          amplitudeControllerRef.current?.push(rms);
        },
      });
      if (testOwner.current === owner) {
        setIsRunning(true);
      }
    } catch (error) {
      if (testOwner.current !== owner) {
        return;
      }
      releaseTest();
      const message = String(error);
      setWarning(`Unable to start VAD test: ${message}`);

      setIsRunning(false);
    } finally {
      if (testOwner.current === owner || testOwner.current === null) {
        setIsStarting(false);
      }
    }
  }

  function stopVADTest() {
    releaseTest();
    setIsRunning(false);
    setSpeechDetected(false);
    amplitudeControllerRef.current?.reset();
  }

  async function checkSystemAudio() {
    setIsCheckingSystem(true);
    setSystemCheck("");
    try {
      const signal = await invoke<boolean>("audio_preflight", { system: true });
      setSystemCheck(
        signal
          ? "System audio detected."
          : "Connected, but no system audio was heard."
      );
    } catch {
      setSystemCheck(
        "System audio is unavailable. Check the device and its permissions."
      );
    } finally {
      setIsCheckingSystem(false);
    }
  }

  function clearDebugHistory() {
    setEvents([]);
    setLastSpeechStartTs(null);
    setLastSpeechEndTs(null);
  }

  const actionLabel = isRunning ? "Stop test" : "Test microphone";

  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-3 rounded-xl bg-(--workspace-tint) p-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-white">
          <Mic aria-hidden size={17} />
        </span>
        <div>
          <h3 className="font-semibold text-sm">Microphone</h3>
          <p className="settings-muted text-xs">System default input</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold text-sm">Input level</h3>
          <p className="settings-muted text-xs" role="status">
            {isRunning
              ? "Listening… speak into your microphone."
              : "Speak during the test to check your input."}
          </p>
        </div>
        <button
          className={settingsPrimary}
          disabled={isStarting || isCheckingSystem || !isTauri()}
          onClick={isRunning ? stopVADTest : startVADTest}
          type="button"
        >
          {isStarting ? "Starting…" : actionLabel}
        </button>
      </div>
      <MicLevelBar controllerRef={amplitudeControllerRef} />
      {!isTauri() && (
        <p className="settings-muted text-xs">
          Microphone testing is available in the desktop app.
        </p>
      )}
      {warning && (
        <p
          className="rounded-lg bg-warning-bg p-3 text-warning-fg text-xs"
          role="alert"
        >
          {warning}
        </p>
      )}
      <div className="settings-row">
        <div>
          <h3>System audio</h3>
          <p>Play audio on your computer while checking.</p>
        </div>
        <button
          className={settingsAction}
          disabled={!isTauri() || isRunning || isStarting || isCheckingSystem}
          onClick={checkSystemAudio}
          type="button"
        >
          {isCheckingSystem ? "Checking…" : "Check system audio"}
        </button>
      </div>
      {systemCheck && (
        <p className="settings-muted text-xs" role="status">
          {systemCheck}
        </p>
      )}
      <details className="settings-details">
        <summary>Advanced diagnostics</summary>
        <p className="settings-muted mt-3 text-xs">
          VAD correlation: {isRunning ? correlationState : "Idle"}
        </p>
        <div className="mt-4 grid grid-cols-2 gap-4 rounded-lg border border-border-subtle bg-bg p-4 text-xs">
          <div className="flex flex-col gap-1.5 text-fg-muted">
            <span className="font-semibold text-[10px] text-fg-subtle uppercase tracking-wider">
              Hardware
            </span>
            <p>
              Audio inputs:{" "}
              <span className="font-medium text-fg">
                {audioDeviceCount === null ? "n/a" : audioDeviceCount}
              </span>
            </p>
          </div>
          <div className="flex flex-col gap-1.5 text-fg-muted">
            <span className="font-semibold text-[10px] text-fg-subtle uppercase tracking-wider">
              Timings
            </span>
            <p>
              Speech Start:{" "}
              <span className="text-fg">
                {formatTimestamp(lastSpeechStartTs)}
              </span>
            </p>
            <p>
              Speech End:{" "}
              <span className="text-fg">
                {formatTimestamp(lastSpeechEndTs)}
              </span>
            </p>
          </div>
        </div>

        <div className="mt-6 overflow-hidden rounded-lg border border-border bg-bg">
          <div className="flex items-center justify-between border-border border-b bg-bg-elevated px-4 py-2">
            <p className="font-medium text-fg text-xs uppercase tracking-wide">
              Event Log
            </p>
            <button
              className="font-medium text-[11px] text-fg-subtle transition-colors hover:text-fg"
              onClick={clearDebugHistory}
              type="button"
            >
              Clear
            </button>
          </div>
          <div className="min-h-[120px] bg-bg p-2">
            {formattedEvents.length === 0 ? (
              <div className="flex h-full items-center justify-center pt-8">
                <p className="text-[11px] text-fg-muted italic">
                  No events recorded
                </p>
              </div>
            ) : (
              <ul className="max-h-[200px] space-y-1.5 overflow-y-auto pr-2">
                {formattedEvents.map((event) => (
                  <li
                    className="flex items-center justify-between rounded px-2 py-1.5 text-[11px] transition-colors hover:bg-bg-subtle"
                    key={event.id}
                  >
                    <span
                      className={`font-semibold uppercase tracking-wider ${event.type === "speech_start" ? "text-success-fg" : "text-fg-subtle"}`}
                    >
                      {event.type.replace("_", " ")}
                    </span>
                    <span className="font-mono text-fg-muted">
                      {event.timeLabel}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </details>
    </div>
  );
}
