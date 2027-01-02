import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { IslandState } from "./island";
import { fit } from "./window";

export function useIsland({
  controls,
  active,
  muted,
  topic,
  commitments,
}: Omit<IslandState, "open">) {
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef(-1);
  useEffect(() => {
    let alive = true;
    const subs = [
      listen("island:toggle", () => setOpen((v) => !v)),
      listen("island:open", () => setOpen(true)),
      listen("island:ready", () => setReady(true)),
    ];
    Promise.all(subs)
      .then(() => (alive ? invoke("open_meeting_pill") : undefined))
      .catch(() => setOpen(true));
    return () => {
      alive = false;
      for (const sub of subs) {
        sub.then((fn) => fn());
      }
    };
  }, []);
  useEffect(() => {
    if (ready) {
      emitTo("meeting-pill", "island:state", {
        controls,
        open,
        active,
        topic,
        commitments,
        muted,
      }).catch(() => undefined);
    }
  }, [controls, ready, open, active, topic, commitments, muted]);
  useLayoutEffect(() => {
    if (controls.hidden || controls.confirming) {
      if (last.current !== 0) {
        fit(0);
      }
      last.current = 0;
      return;
    }
    const el = ref.current;
    if (!el) {
      return;
    }
    // Measure synchronously too: hidden webviews may defer ResizeObserver.
    const measure = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      if (height !== last.current) {
        last.current = height;
        fit(height);
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  });
  useEffect(() => {
    if (controls.hidden || controls.confirming) {
      setOpen(false);
    }
  }, [controls.hidden, controls.confirming]);
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, []);
  return { ref, open, close: () => setOpen(false) };
}
