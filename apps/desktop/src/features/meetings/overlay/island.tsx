import { emitTo, listen } from "@tauri-apps/api/event";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { fit } from "./window";

export interface IslandState {
  active: boolean;
  commitments: number;
  muted: boolean;
  open: boolean;
  topic: string | null;
}

function Wave() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let decay: number | undefined;
    const bars = Array.from(ref.current?.children ?? []) as HTMLElement[];
    const history = bars.map(() => 0);
    const draw = (amplitude: number) => {
      history.shift();
      history.push(Math.sqrt(Math.min(1, Math.max(0, amplitude))));
      for (const [index, bar] of bars.entries()) {
        const level = history[index] ?? 0;
        bar.style.transform = `scaleY(${0.3 + 0.7 * level})`;
      }
    };
    const release = listen<number>("raw-mic-amplitude", ({ payload }) => {
      draw(payload);
      window.clearTimeout(decay);
      decay = window.setTimeout(() => {
        history.fill(0);
        draw(0);
      }, 460);
    });
    return () => {
      window.clearTimeout(decay);
      release.then((fn) => fn());
    };
  }, []);
  return (
    <span aria-hidden className="island-wave" ref={ref}>
      {[8, 14, 21, 16, 24, 18, 12, 9].map((h) => (
        <i key={h} style={{ height: h }} />
      ))}
    </span>
  );
}

export function Island() {
  const [state, setState] = useState<IslandState>({
    open: false,
    active: false,
    muted: false,
    commitments: 0,
    topic: null,
  });
  const [hover, setHover] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [message, setMessage] = useState("");
  const expanded = hover || keyboard || state.open || Boolean(message);
  const listening = state.active
    ? message || "Larity is listening"
    : "Audio paused";
  const text = state.muted ? "Alerts muted" : listening;
  useEffect(() => {
    let timer: number | undefined;
    let previous: IslandState | undefined;
    const release = listen<IslandState>("island:state", ({ payload }) => {
      if (
        previous &&
        (payload.commitments > previous.commitments ||
          payload.topic !== previous.topic)
      ) {
        setMessage(
          payload.commitments > previous.commitments
            ? "Got that down"
            : "Connecting the dots"
        );
        clearTimeout(timer);
        timer = window.setTimeout(() => setMessage(""), 2000);
      }
      previous = payload;
      setState(payload);
    });
    release.then(() => emitTo("meeting-overlay", "island:ready"));
    return () => {
      clearTimeout(timer);
      release.then((fn) => fn());
    };
  }, []);
  const first = useRef(true);
  useLayoutEffect(() => {
    if (expanded || first.current) {
      first.current = false;
      fit(44, expanded);
      return;
    }
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    const timer = window.setTimeout(() => fit(44, false), reduced ? 0 : 280);
    return () => clearTimeout(timer);
  }, [expanded]);
  const toggle = () => emitTo("meeting-overlay", "island:toggle");
  return (
    <div
      className="island-host"
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
    >
      <button
        aria-expanded={state.open}
        aria-label={text}
        className="island"
        data-muted={state.muted || !state.active}
        data-wide={expanded}
        onBlur={() => setKeyboard(false)}
        onClick={toggle}
        onFocus={(e) => setKeyboard(e.currentTarget.matches(":focus-visible"))}
        onKeyDown={(e) => {
          if (e.key === "Escape" && state.open) {
            toggle();
          }
        }}
        type="button"
      >
        <span aria-hidden className="island-logo" />
        <span className="island-label">{text}</span>
        <Wave />
      </button>
    </div>
  );
}
