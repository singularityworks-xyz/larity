import { emitTo, listen } from "@tauri-apps/api/event";
import { Mic, MicOff, PhoneOff, X } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  defaultAppearance,
  palettes,
  readAppearance,
} from "../../auth/appearance";
import type { PillAction, PillControls } from "./use-pill-controls";
import { usePillDrag } from "./use-pill-drag";
import { usePillMotion } from "./use-pill-motion";

export interface IslandState {
  active: boolean;
  commitments: number;
  controls: PillControls;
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
    controls: {
      sessionId: "",
      isHost: false,
      hidden: false,
      micOff: false,
      alertsMuted: false,
      busy: false,
      confirming: false,
    },
    open: false,
    active: false,
    muted: false,
    commitments: 0,
    topic: null,
  });
  const [hover, setHover] = useState(false);
  useLayoutEffect(() => {
    const release = listen<boolean>("island:hover", ({ payload }) =>
      setHover(payload)
    );
    return () => {
      release.then((off) => off());
    };
  }, []);
  const [keyboard, setKeyboard] = useState(false);
  const [message, setMessage] = useState("");
  const { busy, isHost, micOff, sessionId } = state.controls;
  const hidden = state.controls.hidden || state.controls.confirming;
  const expanded =
    !hidden && (hover || keyboard || state.open || Boolean(message));
  const [palette, setPalette] = useState(
    () => readAppearance()?.appearance.palette ?? defaultAppearance.palette
  );
  useEffect(() => {
    const refresh = (e: StorageEvent) => {
      if (e.key !== "larity.appearance") {
        return;
      }
      try {
        const next = JSON.parse(e.newValue ?? "null")?.appearance?.palette;
        if (Object.keys(palettes).includes(next)) {
          setPalette(next);
        }
      } catch {
        return;
      }
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, []);
  const [, highlight, , pigment] = palettes[palette];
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
      if (payload.controls.hidden || payload.controls.confirming) {
        setHover(false);
        setKeyboard(false);
        setMessage("");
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
  const { capsule, label, reduced, left, right } = usePillMotion(
    expanded,
    hidden
  );
  const command = (action: PillAction["action"]) =>
    emitTo("main", "island:action", { action, sessionId } satisfies PillAction);
  const micLabel = micOff
    ? "Unmute Larity microphone"
    : "Mute Larity microphone";
  const endLabel = isHost ? "End meeting" : "Leave meeting";
  const toggle = () => emitTo("meeting-overlay", "island:toggle");
  const drag = usePillDrag(toggle);
  if (hidden) {
    return null;
  }
  return (
    <div
      className="island-host"
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          setKeyboard(false);
        }
      }}
      onFocusCapture={(e) => setKeyboard(e.target.matches(":focus-visible"))}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onPointerMove={() => {
        if (!hover) {
          setHover(true);
        }
      }}
      style={
        {
          "--wave-top": `#${highlight}`,
          "--wave-bottom": `#${pigment}`,
        } as React.CSSProperties
      }
    >
      <motion.button
        aria-label="Dismiss Larity notifications"
        className="pill-action pill-dismiss"
        inert={!expanded}
        onClick={() => command("dismiss")}
        style={left}
        title="Dismiss Larity notifications"
        type="button"
      >
        <X size={17} />
      </motion.button>
      <motion.button
        aria-expanded={state.open}
        aria-label={text}
        className="island"
        data-muted={state.muted || !state.active}
        data-wide={expanded}
        {...drag}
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
      <motion.div className="pill-right" inert={!expanded} style={right}>
        <button
          aria-label={micLabel}
          aria-pressed={micOff}
          className="pill-action"
          disabled={busy}
          onClick={() => command("mic")}
          title={micLabel}
          type="button"
        >
          {micOff ? <MicOff size={17} /> : <Mic size={17} />}
        </button>
        <button
          aria-label={endLabel}
          className="pill-action pill-end"
          disabled={busy}
          onClick={() => command("end")}
          title={endLabel}
          type="button"
        >
          <PhoneOff size={17} />
        </button>
      </motion.div>
    </div>
  );
}
