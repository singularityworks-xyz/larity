import { ChevronDown, ShieldAlert, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { ALERT_CATEGORY_META, type MeetingAlert } from "../alerts/types";

export function LiveAlert({
  alert,
  expandedId,
  onToggleExpand,
  onDismiss,
  onVisible,
}: {
  alert: MeetingAlert;
  expandedId: string | null;
  onToggleExpand: (id: string) => void;
  onDismiss: () => void;
  onVisible?: (id: string, deliveryId: string) => void;
}) {
  const reason = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const deliveryId = alert.deliveryId;
    const target = reason.current;
    if (!(target && deliveryId && onVisible)) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          document.visibilityState === "visible" &&
          entries.some((entry) => entry.intersectionRatio === 1)
        ) {
          observer.disconnect();
          onVisible(alert.id, deliveryId);
        }
      },
      { threshold: 1 }
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [alert.deliveryId, alert.id, onVisible]);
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
        <p ref={reason}>{alert.message || alert.title}</p>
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
