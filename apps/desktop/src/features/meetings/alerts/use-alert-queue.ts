import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { alertReducer, emptyQueue, queueView } from "./queue";
import { ALERT_EXPIRY_MS, type MeetingAlert } from "./types";

interface QueueOptions {
  chronological?: boolean;
  disableExpiry?: boolean;
  dualUrgent?: boolean;
  sessionId: string;
  userId: string;
}

export function useAlertQueue({
  sessionId,
  userId,
  chronological = false,
  dualUrgent = false,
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
    () => queueView(queue, chronological, dualUrgent),
    [queue, chronological, dualUrgent]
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
    const active = new Set(queue.active.map((a) => a.id));
    for (const [id, timer] of expiries) {
      if (!active.has(id) || disableExpiry || view.expanded) {
        window.clearTimeout(timer);
        expiries.delete(id);
      }
    }
    if (disableExpiry || view.expanded) {
      return;
    }
    for (const alert of queue.active) {
      if (expiries.has(alert.id)) {
        continue;
      }
      const ms = ALERT_EXPIRY_MS[alert.severity];
      expiries.set(
        alert.id,
        window.setTimeout(() => dismissAlert(alert.id), ms)
      );
    }
  }, [queue, disableExpiry, dismissAlert, view.expanded]);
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
