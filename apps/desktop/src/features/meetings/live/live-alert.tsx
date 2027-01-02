import { ChevronDown, ShieldAlert, X } from "lucide-react";
import { ALERT_CATEGORY_META, type MeetingAlert } from "../alerts/types";

export function LiveAlert({
  alert,
  expandedId,
  onToggleExpand,
  onDismiss,
}: {
  alert: MeetingAlert;
  expandedId: string | null;
  onToggleExpand: (id: string) => void;
  onDismiss: () => void;
}) {
  const expanded = alert.id === expandedId;
  return (
    <article className="live-alert" data-severity={alert.severity}>
      <div className="live-alert-heading">
        <ShieldAlert size={18} />
        <strong>{ALERT_CATEGORY_META[alert.category].title}</strong>
        <span>{alert.severity}</span>
        <button aria-label="Dismiss" onClick={onDismiss} type="button">
          <X size={16} />
        </button>
      </div>
      <div role={alert.severity === "critical" ? "alert" : "status"}>
        <p>{alert.message || alert.title}</p>
        {alert.suggestion && <p>{alert.suggestion}</p>}
      </div>
      <div className="live-alert-meta">
        <button
          aria-expanded={expanded}
          onClick={() => onToggleExpand(alert.id)}
          type="button"
        >
          Why? <ChevronDown size={14} />
        </button>
        <time>{new Date(alert.timestamp).toLocaleTimeString()}</time>
      </div>
      {expanded && (
        <div className="live-alert-detail">
          {alert.evidence?.utterance && <q>{alert.evidence.utterance}</q>}
          {alert.evidence?.reasoning && <p>{alert.evidence.reasoning}</p>}
          <small>
            {alert.routing === "shared" ? "Shared with team" : "Personal alert"}
          </small>
        </div>
      )}
    </article>
  );
}
