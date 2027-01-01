import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { alertReducer, emptyQueue, queueView } from "./queue";
import { ALERT_EXPIRY_MS, type MeetingAlert } from "./types";

interface QueueOptions {
  chronological?: boolean;
  disableExpiry?: boolean;
  sessionId: string;
  userId: string;
}

export function useAlertQueue({
  sessionId,
  userId,
  chronological = false,
  disableExpiry = false,
}: QueueOptions) {
  const [state, dispatch] = useReducer(alertReducer, undefined, emptyQueue);
  const identity = JSON.stringify([sessionId, userId]);
  const previous = useRef(identity);
  const clearAll = useCallback(() => dispatch({ type: "reset" }), []);
  useEffect(() => {
    if (identity !== previous.current) {
      previous.current = identity;
      clearAll();
    }
  }, [identity, clearAll]);
  const queue = previous.current === identity ? state : emptyQueue();
  const view = useMemo(
    () => queueView(queue, chronological),
    [queue, chronological]
  );
  useEffect(() => {
    if (queue.expanded && !view.expanded) {
      dispatch({ type: "collapse" });
    }
  }, [queue.expanded, view.expanded]);
  const timers = useRef(new Map<string, number>());
  const addAlert = useCallback(
    (alert: MeetingAlert) => dispatch({ type: "add", alert }),
    []
  );
  const dismissAlert = useCallback(
    (id: string) => dispatch({ type: "dismiss", id }),
    []
  );
  const retractAlert = useCallback(
    (id: string) => dispatch({ type: "retract", id }),
    []
  );
  const toggleGroup = useCallback(() => dispatch({ type: "toggle" }), []);

  useEffect(() => {
    const expiries = timers.current;
    const eligible = view.groupSize ? view.visibleAlerts : queue.active;
    // Replayed warnings keep their server deadline even if they are hidden
    // behind a stronger warning or the overlay normally leaves cards open.
    const timed = disableExpiry || view.expanded ? [] : eligible;
    const replayed = queue.active.filter((a) => a.replayUntil !== undefined);
    const toExpire = new Map([...timed, ...replayed].map((a) => [a.id, a]));
    const active = new Set(toExpire.keys());
    for (const [id, timer] of expiries) {
      if (!active.has(id)) {
        window.clearTimeout(timer);
        expiries.delete(id);
      }
    }
    for (const alert of toExpire.values()) {
      if (expiries.has(alert.id)) {
        continue;
      }
      const ms =
        alert.replayUntil === undefined
          ? ALERT_EXPIRY_MS[alert.severity]
          : Math.min(
              ALERT_EXPIRY_MS[alert.severity],
              Math.max(0, alert.replayUntil - Date.now())
            );
      expiries.set(
        alert.id,
        window.setTimeout(() => dismissAlert(alert.id), ms)
      );
    }
  }, [queue, disableExpiry, dismissAlert, view]);
  useEffect(() => {
    const expiries = timers.current;
    return () => {
      for (const timer of expiries.values()) {
        window.clearTimeout(timer);
      }
      expiries.clear();
    };
  }, []);
  return {
    ...view,
    alertHistory: queue.history,
    addAlert,
    retractAlert,
    clearAll,
    dismissAlert,
    toggleGroup,
  };
}
