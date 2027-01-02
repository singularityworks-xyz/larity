import { ChevronDown, ShieldAlert, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ALERT_CATEGORY_META,
  ALERT_EXPIRY_MS,
  type MeetingAlert,
} from "../alerts/types";

interface AlertRegionProps {
  autoExpiryEnabled: boolean;
  exitingIds: Set<string>;
  expandedAlertId: string | null;
  onDismiss: (id: string) => void;
  onToggleExpand: (id: string | null) => void;
  visibleAlerts: MeetingAlert[];
}

function Notice({
  alert,
  controls,
}: {
  alert: MeetingAlert;
  controls: AlertRegionProps;
}) {
  const {
    autoExpiryEnabled,
    exitingIds,
    expandedAlertId,
    onDismiss,
    onToggleExpand,
  } = controls;
  const card = useRef<HTMLDivElement>(null);
  const previousTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) {
      return;
    }
    const top = el.offsetTop;
    const delta = (previousTop.current ?? top) - top;
    previousTop.current = top;
    if (
      !delta ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    el.animate([{ translate: `0 ${delta}px` }, { translate: "0 0" }], {
      duration: 310,
      easing: "cubic-bezier(.2,.85,.24,1)",
    });
  });
  const expanded = expandedAlertId === alert.id;
  const exiting = exitingIds.has(alert.id);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [remaining, setRemaining] = useState(ALERT_EXPIRY_MS[alert.severity]);
  const paused = expanded || hover || focus;
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    if (paused || !autoExpiryEnabled || exiting) {
      return;
    }
    const start = performance.now();
    const timer = window.setTimeout(
      () => {
        if (remaining <= 1000) {
          dismiss.current(alert.id);
        } else {
          setRemaining(Math.max(0, remaining - (performance.now() - start)));
        }
      },
      Math.min(1000, remaining)
    );
    return () => clearTimeout(timer);
  }, [alert.id, remaining, autoExpiryEnabled, paused, exiting]);
  const countdown = paused ? "Paused" : `${Math.ceil(remaining / 1000)}s`;
  return (
    <div
      className="island-notice"
      data-exiting={exiting}
      data-severity={alert.severity}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      ref={card}
    >
      <div className="notice-line">
        <ShieldAlert size={17} />
        <strong>{ALERT_CATEGORY_META[alert.category].title}</strong>
        <span className="sr-only">{alert.severity} priority</span>
        <button
          aria-label="Dismiss alert"
          onBlur={() => setFocus(false)}
          onClick={() => onDismiss(alert.id)}
          onFocus={(e) => setFocus(e.currentTarget.matches(":focus-visible"))}
          type="button"
        >
          <X size={15} />
        </button>
      </div>
      <h3 aria-live="polite">{alert.message || alert.title}</h3>
      {alert.suggestion && <p>{alert.suggestion}</p>}
      {expanded && (
        <div className="notice-evidence">
          {alert.evidence?.utterance && <q>{alert.evidence.utterance}</q>}
          {alert.evidence?.reasoning && <p>{alert.evidence.reasoning}</p>}
          <small>
            {alert.routing === "personal"
              ? "Personal alert"
              : "Shared with team"}{" "}
            · {new Date(alert.timestamp).toLocaleTimeString()}
          </small>
        </div>
      )}
      <div className="notice-foot">
        <button
          aria-expanded={expanded}
          onBlur={() => setFocus(false)}
          onClick={() => onToggleExpand(expanded ? null : alert.id)}
          onFocus={(e) => setFocus(e.currentTarget.matches(":focus-visible"))}
          type="button"
        >
          {expanded ? "Show less" : "Why this alert?"}
          <ChevronDown size={13} />
        </button>
        <span aria-hidden>{autoExpiryEnabled ? countdown : "Persistent"}</span>
      </div>
    </div>
  );
}

export function AlertRegion(controls: AlertRegionProps) {
  return controls.visibleAlerts.map((alert) => (
    <Notice alert={alert} controls={controls} key={alert.id} />
  ));
}
