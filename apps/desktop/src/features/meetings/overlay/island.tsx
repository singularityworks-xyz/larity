import { emitTo, listen } from "@tauri-apps/api/event";
import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { usePillMotion } from "./use-pill-motion";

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
        bar.style.transform = `scaleY(${0.56 + 0.44 * level})`;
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
      {[7, 15, 23, 12, 20, 14, 8].map((h) => (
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
  const { capsule, label, reduced } = usePillMotion(expanded);
  const toggle = () => emitTo("meeting-overlay", "island:toggle");
  return (
    <div
      className="island-host"
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
    >
      <motion.button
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
        style={capsule}
        transition={{ type: "spring", stiffness: 700, damping: 32 }}
        type="button"
        whileTap={reduced ? undefined : { scale: 0.965 }}
      >
        <span aria-hidden className="island-logo" />
        <motion.span className="island-label" style={label}>
          {text}
        </motion.span>
        <Wave />
      </motion.button>
    </div>
  );
}
