import { ALERT_PRIORITY, MAX_VISIBLE_ALERTS, type MeetingAlert } from "./types";

interface Queue {
  active: MeetingAlert[];
  expanded: boolean;
  history: MeetingAlert[];
  seen: Set<string>;
}
type QueueAction =
  | { type: "add"; alert: MeetingAlert }
  | { type: "retract" | "dismiss"; id: string }
  | { type: "toggle" | "reset" | "collapse" };

export function emptyQueue(): Queue {
  return { active: [], history: [], seen: new Set(), expanded: false };
}

const weight = { critical: 4, high: 3, medium: 2, low: 1 };
function rank(a: MeetingAlert, b: MeetingAlert) {
  return (
    weight[b.severity] - weight[a.severity] ||
    ALERT_PRIORITY[a.category] - ALERT_PRIORITY[b.category] ||
    b.timestamp - a.timestamp ||
    a.id.localeCompare(b.id)
  );
}

export function alertReducer(state: Queue, action: QueueAction): Queue {
  switch (action.type) {
    case "reset":
      return emptyQueue();
    case "collapse":
      return state.expanded ? { ...state, expanded: false } : state;
    case "toggle":
      return state.active.length > 1
        ? { ...state, expanded: !state.expanded }
        : state;
    case "add": {
      const { alert } = action;
      if (state.seen.has(alert.id)) {
        return state;
      }
      return {
        ...state,
        seen: new Set(state.seen).add(alert.id),
        active: [alert, ...state.active],
        history: [alert, ...state.history],
      };
    }
    case "retract":
    case "dismiss": {
      const keep = (a: MeetingAlert) => a.id !== action.id;
      const active = state.active.filter(keep);
      const retract = action.type === "retract";
      // A late retry must not resurrect a previously withdrawn item, even if
      // the withdrawal arrived on a faster route than the original alert.
      return {
        active,
        expanded: active.length > 1 && state.expanded,
        history: retract ? state.history.filter(keep) : state.history,
        seen: state.seen.has(action.id)
          ? state.seen
          : new Set(state.seen).add(action.id),
      };
    }
    default:
      return state;
  }
}

export function queueView(
  state: Queue,
  chronological = false,
  dualUrgent = false
) {
  const grouped = state.active.some((a) => a.grouped);
  if (!grouped) {
    const visibleAlerts = chronological
      ? [...state.active].reverse()
      : state.active
          .slice(0, MAX_VISIBLE_ALERTS)
          .sort(
            (a, b) => ALERT_PRIORITY[a.category] - ALERT_PRIORITY[b.category]
          );
    return { visibleAlerts, expanded: false, pendingCount: 0, groupSize: 0 };
  }
  const ordered = [...state.active].sort(rank);
  const count =
    dualUrgent && ordered[1] && weight[ordered[1].severity] >= weight.high
      ? 2
      : 1;
  const expanded = state.expanded && ordered.length > count;
  const visibleAlerts = expanded ? ordered : ordered.slice(0, count);
  return {
    visibleAlerts,
    expanded,
    pendingCount: ordered.length - visibleAlerts.length,
    groupSize: ordered.length,
  };
}
