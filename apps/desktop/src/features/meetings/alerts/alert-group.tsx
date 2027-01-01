import { ChevronDown, Layers } from "lucide-react";
import { useEffect, useRef } from "react";
import { AlertCard } from "./alert-card";
import type { MeetingAlert } from "./types";

export interface AlertGroupProps {
  expanded: boolean;
  expandedAlertId: string | null;
  groupSize: number;
  onDismiss: (id: string) => void;
  onToggleExpand: (id: string | null) => void;
  onToggleGroup: () => void;
  onVisible?: (id: string, deliveryId: string) => void;
  visibleAlerts: MeetingAlert[];
}

export function AlertGroup({
  visibleAlerts,
  groupSize,
  expanded,
  expandedAlertId,
  onDismiss,
  onToggleExpand,
  onToggleGroup,
  onVisible,
}: AlertGroupProps) {
  const list = useRef<HTMLDivElement>(null);
  const leading = visibleAlerts[0];
  const leaderId = groupSize ? leading?.id : undefined;
  useEffect(() => {
    if (leaderId && list.current) {
      list.current.scrollTop = 0;
    }
  }, [leaderId]);
  useEffect(() => {
    if (!(list.current && onVisible)) {
      return;
    }
    const deliveries = new Map(
      visibleAlerts.map((alert) => [alert.id, alert.deliveryId])
    );
    const reasons = new Map<Element, string>();
    for (const card of list.current.querySelectorAll<HTMLElement>(
      "[data-live-alert-id]"
    )) {
      const id = card.dataset.liveAlertId;
      const reason = card.querySelector("[data-alert-reason]");
      if (id && reason && deliveries.get(id)) {
        reasons.set(reason, id);
      }
    }
    if (!reasons.size) {
      return;
    }
    let mounted = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!mounted || document.visibilityState !== "visible") {
          return;
        }
        for (const entry of entries) {
          const id = reasons.get(entry.target);
          const deliveryId = id && deliveries.get(id);
          if (
            id &&
            deliveryId &&
            entry.target.isConnected &&
            entry.intersectionRatio === 1
          ) {
            observer.unobserve(entry.target);
            onVisible(id, deliveryId);
          }
        }
      },
      { threshold: 1 }
    );
    const observe = () => {
      observer.disconnect();
      for (const reason of reasons.keys()) {
        observer.observe(reason);
      }
    };
    observe();
    document.addEventListener("visibilitychange", observe);
    return () => {
      mounted = false;
      observer.disconnect();
      document.removeEventListener("visibilitychange", observe);
    };
  }, [onVisible, visibleAlerts]);
  if (!leading) {
    return null;
  }
  const remaining = groupSize - visibleAlerts.length;
  const compact = groupSize > 0 && !expanded && visibleAlerts.length > 1;
  return (
    <fieldset
      aria-label="Live warnings"
      className="flex min-h-0 flex-col gap-1.5"
    >
      {(expanded || remaining > 0) && (
        <button
          aria-expanded={expanded}
          className="flex w-full shrink-0 items-center gap-2 rounded-button border border-border-strong bg-bg-elevated px-3 py-2 text-left font-medium text-fg text-xs shadow-sm transition-colors hover:bg-bg-overlay focus-visible:outline-2 focus-visible:outline-accent"
          onClick={onToggleGroup}
          type="button"
        >
          <Layers aria-hidden size={14} />
          <span className="flex-1">
            {expanded
              ? "Collapse warnings"
              : `Show ${remaining} more ${remaining === 1 ? "warning" : "warnings"}`}
          </span>
          <ChevronDown
            aria-hidden
            className={expanded ? "rotate-180" : ""}
            size={14}
          />
        </button>
      )}
      <div
        className="grid min-h-0 gap-2 overflow-y-auto overscroll-contain"
        ref={list}
      >
        {visibleAlerts.map((alert) => (
          <AlertCard
            alert={alert}
            compact={compact}
            expandedId={expandedAlertId}
            key={alert.id}
            onDismiss={() => onDismiss(alert.id)}
            onToggleExpand={() =>
              onToggleExpand(expandedAlertId === alert.id ? null : alert.id)
            }
          />
        ))}
      </div>
    </fieldset>
  );
}
