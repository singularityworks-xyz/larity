import { ChevronDown, Mic, RefreshCw, Volume2 } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Dropdown } from "../../../components/dropdown";
import type { AudioDevice } from "../live/capture/use-audio-capture";
import { listInputs, monitorInput } from "./mic-preview";

export interface AudioChoices {
  inputId: string;
  microphone: boolean;
  systemAudio: boolean;
}
const bars = Array.from({ length: 33 }, (_, i) => i - 16);
const compactBars = bars.slice(13, 20);

export function MeetingAudio({
  active,
  choices,
  children,
  compact = false,
  systemAudioSource,
  onChange,
}: {
  active: boolean;
  choices: AudioChoices;
  children?: ReactNode;
  compact?: boolean;
  systemAudioSource?: string;
  onChange: (choices: AudioChoices) => void;
}) {
  const { microphone, systemAudio, inputId } = choices;
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [attempt, retry] = useState(0);
  const [status, setStatus] = useState("Waiting for microphone access…");
  const wave = useRef<HTMLDivElement>(null);
  const refresh = useCallback(() => {
    listInputs()
      .then(setDevices)
      .catch(() => setDevices([]));
  }, []);
  useEffect(() => {
    if (!active) {
      return;
    }
    refresh();
    navigator.mediaDevices?.addEventListener("devicechange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      navigator.mediaDevices?.removeEventListener("devicechange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [active, refresh]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry restarts the selected input.
  useEffect(() => {
    const nodes = Array.from(wave.current?.querySelectorAll("i") ?? []);
    for (const bar of nodes) {
      bar.style.height = "6px";
    }
    if (!(active && microphone)) {
      return;
    }
    const controller = new AbortController();
    const stop = () => controller.abort();
    window.addEventListener("pagehide", stop);
    let ready = false;
    const samples = new Float32Array(17);
    setStatus("Waiting for microphone access…");
    monitorInput(
      inputId,
      (rms) => {
        if (controller.signal.aborted) {
          return;
        }
        if (!ready) {
          ready = true;
          setStatus("Listening locally · Nothing is recorded");
          refresh();
        }
        samples.copyWithin(1, 0, 16);
        samples[0] = Math.max(
          0,
          Math.min(1, (20 * Math.log10(Math.max(rms, 0.000_01)) + 60) / 46)
        );
        for (const [i, node] of nodes.entries()) {
          const n = Math.abs(i - (nodes.length - 1) / 2);
          const height =
            6 +
            Math.round((samples[n] ?? 0) * (compact ? 15 : 92) * (1 - n / 19));
          if (node.style.height !== `${height}px`) {
            node.style.height = `${height}px`;
          }
        }
      },
      controller.signal
    ).catch((error: unknown) => {
      if (controller.signal.aborted) {
        return;
      }
      for (const node of nodes) {
        node.style.height = "6px";
      }
      const message = String(error);
      if (message.includes("Capture is already running")) {
        setStatus(
          "Another Larity session is using the microphone. Stop it and retry."
        );
      } else if (message.includes("Selected microphone unavailable")) {
        setStatus("Selected microphone disconnected. Choose another input.");
      } else {
        setStatus("Check microphone access or choose another input.");
      }
    });
    return () => {
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, [active, microphone, inputId, attempt, refresh, compact]);
  const defaultDevice = devices.find((d) => d.is_default);
  const inputs = [
    {
      value: "",
      label: defaultDevice
        ? `System default · ${defaultDevice.name}`
        : "System default",
    },
    ...devices.map((d) => ({ value: d.id, label: d.name })),
  ];
  if (inputId && !devices.some((d) => d.id === inputId)) {
    inputs.push({ value: inputId, label: "Selected input unavailable" });
  }
  const meter = (
    <div aria-hidden className="input-wave" ref={wave}>
      {(compact ? compactBars : bars).map((n) => (
        <i key={n} />
      ))}
    </div>
  );
  const controls = (
    <>
      <div className="sound-row">
        <Mic />
        <div>
          <label htmlFor="enable-mic">Microphone</label>
          <Dropdown
            aria-label="Microphone input"
            className="input-picker"
            onValueChange={(id) => onChange({ ...choices, inputId: id })}
            options={inputs}
            value={inputId}
          />
        </div>
        <input
          aria-checked={microphone}
          checked={microphone}
          id="enable-mic"
          onChange={() => onChange({ ...choices, microphone: !microphone })}
          role="switch"
          type="checkbox"
        />
      </div>
      <div className="sound-row">
        <Volume2 />
        <div>
          <label htmlFor="enable-system">System audio</label>
          <small>Voices from your meeting app</small>
        </div>
        <input
          aria-checked={systemAudio}
          checked={systemAudio}
          id="enable-system"
          onChange={() => onChange({ ...choices, systemAudio: !systemAudio })}
          role="switch"
          type="checkbox"
        />
      </div>
      <div className="flex min-h-12 items-center justify-between gap-1">
        <small role="status">{microphone ? status : "Microphone off"}</small>
        <button
          aria-label="Refresh inputs and retry microphone"
          onClick={() => {
            refresh();
            retry((n) => n + 1);
          }}
          type="button"
        >
          <RefreshCw size={15} />
        </button>
      </div>
      {children}
    </>
  );
  if (compact) {
    const device =
      devices.find((d) => d.id === inputId) ??
      (inputId ? undefined : defaultDevice);
    return (
      <details className="waiting-audio" inert={!active}>
        <summary>
          {meter}
          <div>
            <strong>
              {microphone
                ? (device?.name ??
                  (inputId ? "Selected microphone" : "System microphone"))
                : "Microphone off"}
            </strong>
            <small>{audioSummary(choices, systemAudioSource)}</small>
          </div>
          <ChevronDown size={14} />
        </summary>
        <section
          aria-label="Audio settings"
          className="meeting-audio waiting-audio-panel"
        >
          {controls}
        </section>
      </details>
    );
  }
  return (
    <section className="meeting-audio" inert={!active}>
      <h2>Meeting audio</h2>
      {meter}
      {controls}
    </section>
  );
}

function audioSummary(
  { microphone, systemAudio }: AudioChoices,
  source?: string
) {
  if (systemAudio) {
    return source ?? "System audio on";
  }
  return microphone ? "Audio settings" : "Enable an audio source to join";
}
