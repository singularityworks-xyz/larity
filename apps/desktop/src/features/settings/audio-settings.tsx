import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { AudioLines, Check, CircleAlert, Mic, Volume2 } from "lucide-react";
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

type MicResult = "detected" | "silent" | "unavailable";

const signalThreshold = 0.015;

const micResultCopy: Record<MicResult, { title: string; detail: string }> = {
  detected: {
    title: "Microphone detected",
    detail: "Your system default input picked up sound.",
  },
  silent: {
    title: "No input detected",
    detail: "Try again while speaking, or check if your microphone is muted.",
  },
  unavailable: {
    title: "Couldn’t start the microphone test",
    detail:
      "Check microphone access and close any active Larity meeting before trying again.",
  },
};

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

  const level = Math.max(0, Math.min(amplitude, 1));
  const percent = Math.round(level * 100);

  return (
    <div className="audio-meter">
      <div className="flex justify-between gap-3">
        <span className="font-semibold text-xs" id="mic-level-label">
          Input level
        </span>
        <span aria-hidden className="settings-muted text-xs tabular-nums">
          {percent}%
        </span>
      </div>
      <meter
        aria-labelledby="mic-level-label"
        className="sr-only"
        max={100}
        min={0}
        value={percent}
      />
      <div aria-hidden className="audio-meter-track">
        <div
          className="audio-meter-fill"
          style={{ transform: `scaleX(${level})` }}
        />
      </div>
    </div>
  );
});

export function AudioSettings() {
  const vadManager = useMemo(() => new VadManager(), []);
  const hasSignal = useRef(false);
  const testOwner = useRef<string | null>(null);
  const [systemCheck, setSystemCheck] = useState("");
  const [isCheckingSystem, setIsCheckingSystem] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [micResult, setMicResult] = useState<MicResult>();
  const [isStopping, setIsStopping] = useState(false);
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

  const releaseTest = useCallback(async () => {
    const owner = testOwner.current;
    if (!owner) {
      return;
    }
    testOwner.current = null;
    vadManager.destroy();
    await invoke("audio_capture_stop", { owner }).catch(() =>
      setWarning(
        "The microphone test could not stop cleanly. Try reopening Larity."
      )
    );
  }, [vadManager]);
  useEffect(
    () => () => {
      releaseTest();
    },
    [releaseTest]
  );

  const correlationState: CorrelationState = speechDetected
    ? TEAM_MEMBER_STATE
    : EXTERNAL_STATE;

  async function startVADTest() {
    if (testOwner.current) {
      return;
    }
    const owner = crypto.randomUUID();
    testOwner.current = owner;
    hasSignal.current = false;
    setMicResult(undefined);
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
          hasSignal.current = true;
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
          if (!Number.isFinite(rms)) {
            return;
          }
          if (rms >= signalThreshold) {
            hasSignal.current = true;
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
      setMicResult("unavailable");
      setWarning(String(error));
      await releaseTest();

      setIsRunning(false);
    } finally {
      if (testOwner.current === owner || testOwner.current === null) {
        setIsStarting(false);
      }
    }
  }

  async function stopVADTest() {
    setIsStopping(true);
    setIsRunning(false);
    setSpeechDetected(false);
    setMicResult(hasSignal.current ? "detected" : "silent");
    amplitudeControllerRef.current?.reset();
    try {
      await releaseTest();
    } finally {
      setIsStopping(false);
    }
  }

  async function checkSystemAudio() {
    setIsCheckingSystem(true);
    setSystemCheck("Playing a short tone and listening for it…");
    try {
      const signal = await invoke<boolean>("audio_preflight", {
        system: true,
        playTestTone: true,
      });
      setSystemCheck(
        signal
          ? "Test tone detected. System audio is working."
          : "Test tone wasn’t heard. Check your output device and volume, then try again."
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

  const onDesktop = isTauri();
  const actionLabel = isRunning ? "Stop test" : "Test microphone";
  const result = micResult ? micResultCopy[micResult] : undefined;
  const StatusIcon = micResult === "detected" ? Check : CircleAlert;

  return (
    <div className="audio-settings">
      <section
        aria-labelledby="microphone-heading"
        className="audio-microphone"
      >
        <div className="audio-card-heading">
          <div className="audio-device">
            <span className="audio-device-icon">
              <Mic aria-hidden size={18} />
            </span>
            <div>
              <h3 id="microphone-heading">Microphone</h3>
              <p className="settings-muted">System default input</p>
            </div>
          </div>
          <button
            className={`${settingsPrimary} audio-action`}
            disabled={
              isStarting || isStopping || isCheckingSystem || !onDesktop
            }
            onClick={isRunning ? stopVADTest : startVADTest}
            type="button"
          >
            {isStarting ? "Starting…" : actionLabel}
          </button>
        </div>
        <MicLevelBar controllerRef={amplitudeControllerRef} />
        <div className="audio-test-status" role="status">
          {result ? (
            <>
              <span className="audio-result-icon" data-result={micResult}>
                <StatusIcon aria-hidden size={16} />
              </span>
              <div>
                <p className="font-semibold">{result.title}</p>
                <p className="settings-muted">{result.detail}</p>
              </div>
            </>
          ) : (
            <>
              <span className="audio-result-icon">
                <AudioLines aria-hidden size={16} />
              </span>
              <div>
                <p className="font-semibold">
                  {isRunning ? "Listening…" : "Check your microphone"}
                </p>
                <p className="settings-muted">
                  {onDesktop
                    ? "Speak normally during the test and watch the input level."
                    : "Run Larity Desktop to test your microphone."}
                </p>
              </div>
            </>
          )}
        </div>
      </section>
      <section aria-labelledby="system-audio-heading" className="audio-system">
        <div className="audio-card-heading">
          <div className="audio-device">
            <span className="audio-device-icon">
              <Volume2 aria-hidden size={17} />
            </span>
            <div>
              <h3 id="system-audio-heading">System audio</h3>
              <p className="settings-muted" id="system-audio-notice">
                Larity will play a short sound to check if it can capture system
                audio.
              </p>
            </div>
          </div>
          <button
            aria-describedby="system-audio-notice"
            className={`${settingsAction} audio-action`}
            disabled={
              !onDesktop ||
              isRunning ||
              isStarting ||
              isStopping ||
              isCheckingSystem
            }
            onClick={checkSystemAudio}
            type="button"
          >
            {isCheckingSystem ? "Checking…" : "Check system audio"}
          </button>
        </div>
        <div role="status">
          {systemCheck && (
            <p className="settings-muted mt-2 text-xs">{systemCheck}</p>
          )}
        </div>
      </section>
      <details className="settings-details">
        <summary>Advanced diagnostics</summary>
        {warning && (
          <p className="mt-3 break-words text-warning-fg text-xs">{warning}</p>
        )}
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
