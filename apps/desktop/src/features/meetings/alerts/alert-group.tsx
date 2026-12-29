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
}: AlertGroupProps) {
  const list = useRef<HTMLDivElement>(null);
  const leading = visibleAlerts[0];
  const leaderId = groupSize ? leading?.id : undefined;
  useEffect(() => {
    if (leaderId && list.current) {
      list.current.scrollTop = 0;
    }
  }, [leaderId]);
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
