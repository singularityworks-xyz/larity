import { Check, Sunrise } from "lucide-react";
import { type Appearance, palettes } from "../auth/appearance";

const paletteNames = Object.keys(palettes) as Appearance["palette"][];

export function AppearanceSettings({
  appearance,
  name,
  onChange,
}: {
  appearance: Appearance;
  name?: string;
  onChange: (change: Partial<Appearance>) => void;
}) {
  return (
    <div className="grid gap-5">
      <div className="workspace-hero relative overflow-hidden rounded-2xl p-4">
        <div aria-hidden className="workspace-hero-gradient" />
        <p className="flex items-center gap-2 font-semibold text-xs">
          <Sunrise aria-hidden size={16} /> Dashboard preview
        </p>
        <p className="mt-1 font-['Space_Grotesk'] font-semibold text-[clamp(1.4rem,4cqw,2.1rem)] tracking-tight">
          Good morning{name ? `, ${name}` : ""}.
        </p>
        <div
          aria-hidden
          className="mt-3 grid @min-[420px]:grid-cols-4 grid-cols-2 gap-2"
        >
          {["Recent recaps", "Due in 7 days", "Meetings today", "Overdue"].map(
            (label) => (
              <div
                className="rounded-lg bg-white/85 p-2 font-medium text-xs"
                key={label}
              >
                {label}
                <span className="mt-1 block font-semibold text-base">—</span>
              </div>
            )
          )}
        </div>
      </div>
      <fieldset className="min-w-0">
        <legend className="mb-2 font-semibold text-sm">
          Workspace palette
        </legend>
        <div className="grid @min-[440px]:grid-cols-4 grid-cols-2 gap-2">
          {paletteNames.map((palette) => {
            const selected = palette === appearance.palette;
            return (
              <button
                aria-pressed={selected}
                className="grid min-h-16 justify-items-center gap-1 rounded-lg border border-transparent px-1 py-2 text-xs hover:bg-(--workspace-row) aria-pressed:border-(--workspace-line) aria-pressed:bg-(--workspace-tint) aria-pressed:font-semibold"
                key={palette}
                onClick={() => onChange({ palette })}
                type="button"
              >
                <span
                  aria-hidden
                  className="grid size-7 place-items-center rounded-full text-white"
                  style={{
                    background: `linear-gradient(145deg, #${palettes[palette][0]}, #${palettes[palette][3]}, #${palettes[palette][4]} 60%, #${palettes[palette][2]})`,
                  }}
                >
                  {selected && (
                    <Check className="rounded-full bg-black/35" size={16} />
                  )}
                </span>
                {palette}
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="grid gap-3 border-(--workspace-line) border-t pt-4">
        {(["gradient", "grain"] as const).map((key) => (
          <label className="grid gap-2 font-semibold text-sm" key={key}>
            <span className="flex justify-between gap-2">
              {key === "gradient" ? "Gradient strength" : "Grain"}
              <span aria-hidden className="settings-muted tabular-nums">
                {appearance[key]}%
              </span>
            </span>
            <input
              aria-valuetext={`${appearance[key]}%`}
              className="w-full accent-(--workspace-strong)"
              max={100}
              min={0}
              onChange={(event) =>
                onChange({ [key]: event.currentTarget.valueAsNumber })
              }
              type="range"
              value={appearance[key]}
            />
          </label>
        ))}
      </div>
    </div>
  );
}
