import { useState } from "react";
import { createPortal } from "react-dom";
import type { MeetingAlert } from "../alerts/types";
import { useAlertQueue } from "../alerts/use-alert-queue";
import { AlertRegion } from "../overlay/alert-region";
import "../overlay/island.css";

// Browser-only meetings have no native overlay windows. Render the same cards
// above the meeting without intercepting clicks outside their bounds.
export function BrowserAlerts({
  alerts,
  muted,
}: {
  alerts: MeetingAlert[];
  muted: boolean;
}) {
  const queue = useAlertQueue({
    sessionId: "preview",
    userId: "preview",
    chronological: true,
    disableExpiry: true,
  });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  function notify() {
    const alert = alerts[index % alerts.length];
    if (!alert) {
      return;
    }
    queue.addAlert({
      ...alert,
      id: crypto.randomUUID(),
      timestamp: Date.now(),
    });
    setIndex((i) => i + 1);
  }
  return (
    <>
      <button
        className="live-control"
        disabled={muted}
        onClick={notify}
        type="button"
      >
        Preview alert
      </button>
      {createPortal(
        <div className="island-window browser-alerts">
          <AlertRegion
            autoExpiryEnabled
            exitingIds={new Set()}
            expandedAlertId={expanded}
            onDismiss={queue.dismissAlert}
            onToggleExpand={setExpanded}
            visibleAlerts={
              muted ? [] : queue.visibleAlerts.slice(0, 2).reverse()
            }
          />
        </div>,
        document.body
      )}
    </>
  );
}
