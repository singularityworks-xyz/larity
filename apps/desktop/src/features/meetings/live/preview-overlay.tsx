import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { type OverlaySnapshot, useOverlaySnapshot } from "../overlay/snapshot";
import {
  closeOverlayWindow,
  createOverlayWindow,
  type OverlayWindowParams,
} from "../overlay/window";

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
  useEffect(() => {
    const release = listen<{ sessionId: string }>(
      "overlay:end-meeting",
      (e) => {
        if (e.payload.sessionId === sessionId) {
          onEnd();
          invoke("focus_meeting_panel").catch(() => setError(true));
        }
      }
    );
    return () => {
      release.then((fn) => fn());
    };
  }, [sessionId, onEnd]);
  useEffect(() => {
    const release = listen<string>("overlay:ready", (e) => {
      if (e.payload === sessionId) {
        setReady(true);
      }
    });
    return () => {
      release.then((fn) => fn());
      closeOverlayWindow();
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
          await createOverlayWindow(params);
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
