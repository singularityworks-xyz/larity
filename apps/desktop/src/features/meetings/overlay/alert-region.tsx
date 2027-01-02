import { ChevronDown, ShieldAlert, X } from "lucide-react";
import { motion, type Transition, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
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
  onVisible?: (id: string, deliveryId: string) => void;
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
    onVisible,
    onToggleExpand,
  } = controls;
  const reduced = useReducedMotion();
  const expanded = expandedAlertId === alert.id;
  const exiting = exitingIds.has(alert.id);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [remaining, setRemaining] = useState<number>(
    ALERT_EXPIRY_MS[alert.severity]
  );
  const card = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);
  useEffect(() => {
    if (!card.current) {
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) {
          setInView(entry.intersectionRatio >= 0.5);
        }
      },
      { threshold: 0.5 }
    );
    observer.observe(card.current);
    return () => observer.disconnect();
  }, []);
  const reason = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const deliveryId = alert.deliveryId;
    const target = reason.current;
    if (!(target && deliveryId && onVisible && !exiting)) {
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
  }, [alert.deliveryId, alert.id, exiting, onVisible]);
  const paused = expanded || hover || focus || !inView;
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
  const transition: Transition = exiting
    ? { duration: 0.19, ease: [0.4, 0, 0.8, 0.5] }
    : {
        type: "spring",
        stiffness: 375,
        damping: 32,
        opacity: { duration: 0.15, ease: "easeOut" },
      };
  const countdown = paused ? "Paused" : `${Math.ceil(remaining / 1000)}s`;
  return (
    <motion.div
      layout={reduced ? false : "position"}
      ref={card}
      transition={{ layout: { type: "spring", stiffness: 405, damping: 40 } }}
    >
      <motion.div
        animate={
          exiting
            ? { opacity: 0, y: -12, scale: 0.96 }
            : { opacity: 1, y: 0, scale: 1 }
        }
        className="island-notice"
        data-exiting={exiting}
        data-severity={alert.severity}
        initial={reduced ? false : { opacity: 0, y: -26, scale: 0.86 }}
        onPointerEnter={() => setHover(true)}
        onPointerLeave={() => setHover(false)}
        transition={reduced ? { duration: 0 } : transition}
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
        <h3 aria-live="polite" ref={reason}>
          {alert.message || alert.title}
        </h3>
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
          <span aria-hidden>
            {autoExpiryEnabled ? countdown : "Persistent"}
          </span>
        </div>
      </motion.div>
    </motion.div>
  );
}

export function AlertRegion(controls: AlertRegionProps) {
  return controls.visibleAlerts.map((alert) => (
    <Notice alert={alert} controls={controls} key={alert.id} />
  ));
}
