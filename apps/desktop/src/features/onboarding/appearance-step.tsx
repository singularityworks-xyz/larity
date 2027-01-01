import { Check, Moon, Sun } from "lucide-react";
import { type Appearance, palettes } from "../auth/appearance";

export function AppearanceStep({
  value,
  onChange,
  onComplete,
  onCheckDevices,
  busy,
}: {
  value: Appearance;
  onChange: (value: Appearance, boost?: boolean) => void;
  onComplete: () => void;
  onCheckDevices: () => void;
  busy: boolean;
}) {
  return (
    <section aria-label="Appearance" className="appearance-step">
      <fieldset aria-label="Color mode" className="appearance-modes">
        <button
          aria-label="Light mode"
          aria-pressed={value.mode === "light"}
          onClick={() => onChange({ ...value, mode: "light" }, true)}
          type="button"
        >
          <Sun size={14} />
        </button>
        <button
          aria-label="Dark mode"
          aria-pressed={value.mode === "dark"}
          onClick={() => onChange({ ...value, mode: "dark" }, true)}
          type="button"
        >
          <Moon size={14} />
        </button>
      </fieldset>
      <h2>Make Larity yours</h2>
      <p className="desc">Choose a palette for your workspace.</p>
      <fieldset aria-label="Palette" className="appearance-swatches">
        {(Object.keys(palettes) as Appearance["palette"][]).map((palette) => (
          <button
            aria-label={palette}
            aria-pressed={value.palette === palette}
            key={palette}
            onClick={() => onChange({ ...value, palette }, true)}
            style={{
              background: `linear-gradient(145deg, ${[...palettes[palette]]
                .reverse()
                .map((hex) => `#${hex}`)
                .join(",")})`,
            }}
            title={palette}
            type="button"
          >
            {value.palette === palette ? <Check size={15} /> : null}
          </button>
        ))}
      </fieldset>
      <output aria-live="polite">{value.palette}</output>
      {(["gradient", "grain"] as const).map((key) => (
        <label className="appearance-slider" key={key}>
          {key === "grain" ? "Grain" : "Gradient"}
          <input
            aria-valuetext={`${value[key]}%`}
            max={100}
            min={0}
            onChange={(event) =>
              onChange({ ...value, [key]: event.target.valueAsNumber })
            }
            type="range"
            value={value[key]}
          />
          <span aria-hidden="true">{value[key]}%</span>
        </label>
      ))}
      <div className="appearance-actions">
        <button
          className="submit"
          disabled={busy}
          onClick={onComplete}
          type="button"
        >
          Open Larity <span aria-hidden="true">→</span>
        </button>
        <button
          className="appearance-device-check"
          onClick={onCheckDevices}
          type="button"
        >
          Check your devices
        </button>
      </div>
    </section>
  );
}
