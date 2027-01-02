import { Dropdown } from "../../../components/dropdown";
import type { AudioDevice } from "./capture/use-audio-capture";

interface AudioChoice {
  devices: AudioDevice[];
  enabled: boolean;
  select: (id: string) => void;
  selected: string;
  setEnabled: (enabled: boolean) => void;
}

function options(
  devices: AudioDevice[],
  selected: string,
  defaultLabel: string,
  initialName?: string
) {
  return [
    { value: "", label: defaultLabel },
    ...(selected && !devices.some((device) => device.id === selected)
      ? [
          {
            value: selected,
            label: initialName ?? "Selected source unavailable",
            disabled: true,
          },
        ]
      : []),
    ...devices.map(({ id, name }) => ({ value: id, label: name })),
  ];
}

export function LiveAudioControls({
  active,
  busy,
  mic,
  system,
  platform,
  systemName,
  refreshing,
  onToggleCapture,
  onRefresh,
}: {
  active: boolean;
  busy: boolean;
  mic: AudioChoice;
  system: AudioChoice;
  platform: "mac" | "windows" | "linux";
  systemName?: string;
  refreshing: boolean;
  onToggleCapture: () => void;
  onRefresh: () => void;
}) {
  const disabled = active || busy;
  return (
    <>
      <p className="mb-3 text-fg-muted text-sm">
        These settings control Larity’s capture. Stop capture before changing a
        source, then start it again.
      </p>
      <fieldset className="live-audio-sources" disabled={disabled}>
        <div>
          <label className="flex items-center gap-2">
            <input
              checked={mic.enabled}
              onChange={(e) => mic.setEnabled(e.target.checked)}
              type="checkbox"
            />{" "}
            Capture microphone
          </label>
          <Dropdown
            aria-label="Microphone source"
            className="live-control border border-border"
            disabled={disabled || !mic.enabled}
            onValueChange={mic.select}
            options={options(mic.devices, mic.selected, "Default microphone")}
            value={mic.selected}
          />
        </div>
        <div>
          <label className="flex items-center gap-2">
            <input
              checked={system.enabled}
              onChange={(e) => system.setEnabled(e.target.checked)}
              type="checkbox"
            />{" "}
            Capture system audio
          </label>
          {platform === "linux" ? (
            <p className="text-fg-muted text-xs">
              Uses the default system audio output.
            </p>
          ) : (
            <Dropdown
              aria-label="System audio source"
              className="live-control border border-border"
              disabled={disabled || !system.enabled}
              onValueChange={system.select}
              options={options(
                system.devices,
                system.selected,
                platform === "mac" ? "All applications" : "Default output",
                systemName
              )}
              value={system.selected}
            />
          )}
        </div>
      </fieldset>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          className="live-control border border-border"
          disabled={busy || !(active || mic.enabled || system.enabled)}
          onClick={onToggleCapture}
          type="button"
        >
          {active ? "Stop capture" : "Start capture"}
        </button>
        <button
          className="live-control"
          disabled={busy || refreshing}
          onClick={onRefresh}
          type="button"
        >
          {refreshing ? "Checking devices…" : "Refresh devices"}
        </button>
      </div>
    </>
  );
}
