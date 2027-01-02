import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useState } from "react";
import { type OverlaySnapshot, useOverlaySnapshot } from "../overlay/snapshot";
import {
  closeOverlayWindow,
  createOverlayWindow,
  type OverlayWindowParams,
} from "../overlay/window";

// A meeting can unmount while Tauri is still constructing its windows.
let lifecycle = Promise.resolve();
function schedule(task: () => Promise<void>) {
  const result = lifecycle.then(task);
  lifecycle = result.catch(() => undefined);
  return result;
}

export function PreviewOverlay({
  params,
  snapshot,
  onEnd,
}: {
  params: OverlayWindowParams;
  snapshot: OverlaySnapshot;
  onEnd: () => void;
}) {
  const [error, setError] = useState(false);
  const [ready, setReady] = useState(false);
  const { sessionId } = params;
  useOverlaySnapshot(sessionId, snapshot.captureActive, () => snapshot);
  const end = useEffectEvent(onEnd);
  const initialParams = useEffectEvent(() => params);
  useEffect(() => {
    const release = listen<{ sessionId: string }>(
      "overlay:end-meeting",
      (e) => {
        if (e.payload.sessionId === sessionId) {
          end();
          invoke("focus_meeting_panel").catch(() => setError(true));
        }
      }
    );
    return () => {
      release.then((fn) => fn());
    };
  }, [sessionId]);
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
    if (!(ready && snapshot.captureActive)) {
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
  }, [ready, snapshot.captureActive]);
  return (
    <button
      className="live-control"
      onClick={async () => {
        setError(false);
        try {
          await schedule(() => createOverlayWindow(params));
          if (ready) {
            await emitTo("meeting-overlay", "overlay:snapshot", snapshot);
          }
        } catch {
          setError(true);
        }
      }}
      type="button"
    >
      {error ? "Retry overlay" : "Overlay"}
    </button>
  );
}
