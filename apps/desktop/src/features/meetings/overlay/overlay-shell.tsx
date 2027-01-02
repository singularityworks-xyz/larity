import { invoke } from "@tauri-apps/api/core";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useState } from "react";
import { AlertRegion } from "./alert-region";
import { AmbientStrip } from "./ambient-strip";
import { OverlayFooter } from "./overlay-footer";
import { RecentAlerts } from "./recent-alerts";
import { useIsland } from "./use-island";
import { useOverlayData } from "./use-overlay-data";

import type { OverlayWindowParams } from "./window";

function formatElapsed(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

async function closeSelf() {
  try {
    await getCurrentWindow().close();
  } catch {
    window.close();
  }
}

export function OverlayShell({ params }: { params: OverlayWindowParams }) {
  const data = useOverlayData(params);
  const [mapping, setMapping] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [actionError, setActionError] = useState("");
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});

  const { ref, open, close } = useIsland({
    controls: data.controls,
    active: data.captureActive,
    muted: data.alertsMuted,
    commitments: data.commitmentCount,
    topic: data.currentTopic,
  });
  useEffect(() => {
    if (!open) {
      return;
    }
    const tick = () => setElapsedMs(Math.max(0, Date.now() - data.startedAtMs));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [data.startedAtMs, open]);

  useEffect(() => {
    const unlisten = listen("meeting:ended", () => {
      closeSelf().catch(() => {
        // window may already be closing
      });
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => undefined);
    };
  }, []);

  const reportVisible = useCallback(
    (id: string, deliveryId: string) => {
      getCurrentWindow()
        .isVisible()
        .then((visible) => {
          if (visible) {
            return emitTo("main", "overlay:alert-visible", {
              sessionId: params.sessionId,
              id,
              deliveryId,
            });
          }
        })
        .catch(() => undefined);
    },
    [params.sessionId]
  );

  async function request(action: "end" | "alerts" | "focus") {
    setActionError("");
    try {
      if (action === "focus") {
        await invoke("focus_meeting_panel");
      } else {
        await emitTo("main", "island:action", {
          sessionId: data.sessionId,
          action,
        });
      }
      if (action !== "alerts") {
        close();
      }
    } catch {
      setActionError("Couldn’t reach the meeting. Try again.");
    }
  }

  if (data.controls.hidden || data.controls.confirming) {
    return null;
  }
  return (
    <div className="island-scroll">
      <div className="island-stack" ref={ref}>
        {open && (
          <section className="island-panel">
            <div className="island-title">
              <strong>
                {data.clientName} · {data.meetingTitle}
              </strong>
              <time>{formatElapsed(elapsedMs)}</time>
            </div>
            <AmbientStrip
              connectedTeammates={data.connectedTeammates}
              constraintCount={data.constraintCount}
              currentSpeaker={data.currentSpeaker}
              currentTopic={data.currentTopic}
              isMicActive={data.isMicActive}
            />

            <OverlayFooter
              alertsMuted={data.alertsMuted}
              autoExpiryEnabled={data.autoExpiryEnabled}
              isEndingBusy={data.controls.busy}
              isHost={data.role === "host"}
              onClear={data.visibleAlerts.length ? data.clearAlerts : undefined}
              onEndMeeting={() => request("end")}
              onExpandToPanel={() => request("focus")}
              onMuteAlerts={() => request("alerts")}
              onToggleAutoExpiry={() =>
                data.setAutoExpiryEnabled(!data.autoExpiryEnabled)
              }
              pendingCount={data.pendingCount}
            />
            {actionError && (
              <p className="px-4 pb-2" role="alert">
                {actionError}
              </p>
            )}
            {data.expandable && !data.alertsMuted && (
              <div className="island-actions">
                <button
                  aria-expanded={data.groupExpanded}
                  onClick={data.toggleGroup}
                  type="button"
                >
                  {data.groupExpanded
                    ? "Show fewer alerts"
                    : "Show all active alerts"}
                </button>
              </div>
            )}
            <RecentAlerts alerts={data.dismissed} />
          </section>
        )}
        <div
          className="notice-list"
          data-compact={open && data.dismissed.length > 0}
        >
          <AlertRegion
            autoExpiryEnabled={data.autoExpiryEnabled}
            exitingIds={data.exitingIds}
            expandedAlertId={data.expandedAlertId}
            onDismiss={data.dismissAlert}
            onToggleExpand={data.setExpandedAlertId}
            onVisible={reportVisible}
            visibleAlerts={data.visibleAlerts}
          />
        </div>

        {data.identityGuesses.length > 0 && (
          <div className="island-panel flex flex-col gap-2 p-2">
            {data.identityGuesses.map((guess) => (
              <div
                className="flex flex-col gap-2 rounded border border-border bg-bg/80 p-2 shadow-lg backdrop-blur"
                key={guess.id}
              >
                <p className="text-fg text-xs">{guess.question}</p>
                {cardErrors[guess.id] && (
                  <p className="text-[10px] text-red-400 leading-tight">
                    {cardErrors[guess.id]}
                  </p>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    className="rounded bg-bg-subtle px-2 py-1 text-[10px] text-fg hover:bg-bg-hover disabled:opacity-50"
                    disabled={mapping}
                    onClick={() => {
                      data.setIdentityGuesses((prev) =>
                        prev.filter((g) => g.id !== guess.id)
                      );
                      if (cardErrors[guess.id]) {
                        setCardErrors((prev) => {
                          const next = { ...prev };
                          delete next[guess.id];
                          return next;
                        });
                      }
                    }}
                    type="button"
                  >
                    Dismiss
                  </button>
                  <button
                    className="rounded bg-accent px-2 py-1 text-[10px] text-on-accent hover:bg-accent/80 disabled:opacity-50"
                    disabled={mapping}
                    onClick={async () => {
                      if (mapping) {
                        return;
                      }
                      try {
                        setMapping(true);
                        await requestMapping({
                          sessionId: data.sessionId,
                          deepgramIndex: guess.index,
                          clientMemberId: guess.memberId,
                        });
                        await emit("overlay:speaker-mapped", {
                          sessionId: data.sessionId,
                          deepgramIndex: guess.index,
                          clientMemberId: guess.memberId,
                        });
                        data.setIdentityGuesses((prev) =>
                          prev.filter((g) => g.id !== guess.id)
                        );
                        if (cardErrors[guess.id]) {
                          setCardErrors((prev) => {
                            const next = { ...prev };
                            delete next[guess.id];
                            return next;
                          });
                        }
                      } catch {
                        setCardErrors((prev) => ({
                          ...prev,
                          [guess.id]:
                            "Could not save speaker. Try again in the main window.",
                        }));
                      } finally {
                        setMapping(false);
                      }
                    }}
                    type="button"
                  >
                    {mapping ? "Confirming..." : "Confirm"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

async function requestMapping(input: {
  sessionId: string;
  deepgramIndex: string;
  clientMemberId: string;
}) {
  const requestId = crypto.randomUUID();
  let finish: (saved: boolean) => void = () => undefined;
  const done = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  const release = await listen<boolean>(`mapping:${requestId}`, (e) =>
    finish(e.payload)
  );
  const timer = setTimeout(() => finish(false), 10_000);
  try {
    await emit("overlay:map", { ...input, requestId });
    if (!(await done)) {
      throw new Error("Mapping unavailable");
    }
  } finally {
    clearTimeout(timer);
    release();
  }
}
