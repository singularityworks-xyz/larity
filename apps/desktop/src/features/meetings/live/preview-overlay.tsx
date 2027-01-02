import { isTauri } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useState } from "react";
import { type OverlaySnapshot, useOverlaySnapshot } from "../overlay/snapshot";
import {
  closeOverlayWindow,
  createOverlayWindow,
  type OverlayWindowParams,
} from "../overlay/window";
import { BrowserAlerts } from "./browser-alerts";
import { previewHistory } from "./preview-history";

// A meeting can unmount while Tauri is still constructing its windows.
let lifecycle = Promise.resolve();
function schedule(task: () => Promise<void>) {
  const result = lifecycle.then(task);
  lifecycle = result.catch(() => undefined);
  return result;
}

interface PreviewProps {
  micOff: boolean;
  muted: boolean;
  onRestore?: () => void;
  params: OverlayWindowParams;
  snapshot: OverlaySnapshot;
}
export function PreviewOverlay(props: PreviewProps) {
  if (!isTauri()) {
    return <BrowserAlerts alerts={props.snapshot.alerts} muted={props.muted} />;
  }
  return <DesktopOverlay {...props} />;
}
function DesktopOverlay({
  params,
  snapshot,
  muted,
  micOff,
  onRestore,
}: PreviewProps) {
  const [error, setError] = useState(false);
  const [ready, setReady] = useState(false);
  const { sessionId } = params;
  useOverlaySnapshot(sessionId, snapshot.captureActive, () => ({
    ...snapshot,
    alerts: [],
    dismissed: previewHistory(Date.now()),
  }));
  const [index, setIndex] = useState(0);
  function notify() {
    const alert = snapshot.alerts[index % snapshot.alerts.length];
    if (!alert) {
      return;
    }
    setIndex((i) => i + 1);
    emitTo("meeting-overlay", "overlay-data", {
      type: "alert",
      payload: {
        ...alert,
        id: crypto.randomUUID(),
        sessionId,
        timestamp: Date.now(),
        targetUserId: alert.routing === "personal" ? params.userId : undefined,
        speaker: { type: "TEAM", userId: params.userId, confidence: 1 },
      },
    }).catch(() => setError(true));
  }
  const play = useEffectEvent(notify);
  useEffect(() => {
    if (!ready) {
      return;
    }
    const first = setTimeout(() => play(), 1200);
    const second = setTimeout(() => play(), 4600);
    return () => {
      clearTimeout(first);
      clearTimeout(second);
    };
  }, [ready]);
  const initialParams = useEffectEvent(() => params);
  useEffect(() => {
    let mounted = true;
    let started = false;
    const options = initialParams();
    const release = listen<string>("overlay:ready", (e) => {
      if (mounted && e.payload === sessionId) {
        setReady(true);
      }
    });
    // Wait for listeners and skip React's transient StrictMode mount.
    schedule(async () => {
      await release;
      if (!mounted) {
        return;
      }
      started = true;
      await createOverlayWindow(options);
    }).catch(() => {
      if (mounted) {
        setError(true);
      }
    });
    return () => {
      mounted = false;
      release.then((fn) => fn()).catch(() => undefined);
      if (started) {
        schedule(closeOverlayWindow);
      }
    };
  }, [sessionId]);
  useEffect(() => {
    if (micOff || onRestore || !(ready && snapshot.captureActive)) {
      return;
    }
    const timer = setInterval(
      () =>
        emitTo("meeting-pill", "raw-mic-amplitude", Math.random() ** 2).catch(
          () => undefined
        ),
      110
    );
    return () => clearInterval(timer);
  }, [ready, snapshot.captureActive, micOff, onRestore]);
  return (
    <>
      <button
        className="live-control"
        onClick={async () => {
          if (onRestore) {
            onRestore();
            return;
          }
          setError(false);
          try {
            await schedule(() => createOverlayWindow(params));
          } catch {
            setError(true);
          }
        }}
        type="button"
      >
        {error ? "Retry overlay" : "Overlay"}
      </button>
      {ready && !onRestore && (
        <button
          className="live-control"
          disabled={muted}
          onClick={notify}
          title={muted ? "Unmute alerts to preview" : undefined}
          type="button"
        >
          Preview alert
        </button>
      )}
    </>
  );
}
