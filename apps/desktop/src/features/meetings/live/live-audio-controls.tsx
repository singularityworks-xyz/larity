import { Mic, MicOff, Volume2, VolumeX } from "lucide-react";
import { Dropdown, type DropdownOption } from "../../../components/dropdown";
import type { AudioDevice, AudioSources } from "./capture/use-audio-capture";

export function LiveAudioControls({
  sources,
  inputs,
  outputs,
  busy,
  platform,
  systemName,
  micOnly,
  onChange,
  onRefresh,
}: {
  sources: AudioSources;
  inputs: AudioDevice[];
  outputs: AudioDevice[];
  busy?: boolean;
  platform: "mac" | "windows" | "linux";
  systemName?: string;
  micOnly?: boolean;
  onChange: (next: AudioSources) => void;
  onRefresh?: () => void;
}) {
  function picker(
    key: keyof AudioSources,
    devices: AudioDevice[],
    label: string,
    fallback: string
  ) {
    const selected = sources[key];
    const mic = key === "mic";
    const Icon = mic ? Mic : Volume2;
    const Off = mic ? MicOff : VolumeX;
    const options: DropdownOption[] = [
      { value: "device:", label: fallback },
      ...devices
        .filter((d) => d.id)
        .map((d) => ({ value: `device:${d.id}`, label: d.name })),
    ];
    if (selected && !devices.some((d) => d.id === selected)) {
      options.push({
        value: `device:${selected}`,
        label: (!mic && systemName) || "Unavailable source",
        disabled: true,
      });
    }
    options.push({
      value: "off",
      label: mic ? "Microphone off" : "System audio off",
    });
    return (
      <div className="live-picker" data-off={selected === null}>
        {selected === null ? <Off size={16} /> : <Icon size={16} />}
        <Dropdown
          aria-label={label}
          disabled={busy}
          onOpen={onRefresh}
          onValueChange={(value) =>
            onChange({
              ...sources,
              [key]: value === "off" ? null : value.slice(7),
            })
          }
          options={options}
          value={selected === null ? "off" : `device:${selected}`}
        />
      </div>
    );
  }
  return (
    <>
      {picker("mic", inputs, "Microphone source", "Default microphone")}
      {!micOnly &&
        picker(
          "system",
          outputs,
          "System audio source",
          platform === "mac" ? "All applications" : "Default output"
        )}
    </>
  );
}
