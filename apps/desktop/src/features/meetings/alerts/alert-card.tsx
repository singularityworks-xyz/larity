import type { LucideIcon } from "lucide-react";
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  Expand,
  Gauge,
  GitBranch,
  HelpCircle,
  Lightbulb,
  ListChecks,
  Lock,
  Mic,
  ShieldAlert,
  Undo2,
  User,
  Users,
  UserX,
  X,
} from "lucide-react";
import { ALERT_CATEGORY_META, type MeetingAlert } from "./types";

interface AlertCardProps {
  alert: MeetingAlert;
  compact?: boolean;
  expandedId?: string | null;
  isHistoryView?: boolean;
  onDismiss?: () => void;
  onToggleExpand?: (id: string) => void;
  style?: React.CSSProperties;
}

const ICON_MAP: Record<string, LucideIcon> = {
  "git-branch": GitBranch,
  users: Users,
  "alert-triangle": AlertTriangle,
  expand: Expand,
  "undo-2": Undo2,
  "help-circle": HelpCircle,
  lock: Lock,
  mic: Mic,
  gauge: Gauge,
  "shield-alert": ShieldAlert,
  "user-x": UserX,
  "list-checks": ListChecks,
};

const SEVERITY_COLOR_CLASS: Record<string, string> = {
  critical: "text-danger",
  high: "text-danger",
  medium: "text-warning",
  low: "text-info",
};

export function AlertCard({
  alert,
  onDismiss,
  expandedId,
  onToggleExpand,
  isHistoryView = false,
  compact = false,
  style,
}: AlertCardProps) {
  const isExpanded = expandedId === alert.id;

  const condensed = compact && !isExpanded;
  const meta = ALERT_CATEGORY_META[alert.category];

  const routingColorClass =
    alert.routing === "shared" ? "border-l-accent" : "border-l-warning";
  const border =
    alert.severity === "critical" ? "border-l-danger" : routingColorClass;

  const IconComponent = ICON_MAP[meta.iconKey] || AlertCircle;

  return (
    <div
      className={`relative flex w-full min-w-0 flex-col rounded-button border border-border-strong border-l-[3px] bg-bg-elevated text-sm shadow-sm ${border}`}
      data-live-alert-id={isHistoryView ? undefined : alert.id}
      style={style}
    >
      <div
        className={
          condensed
            ? "flex flex-col gap-0.5 px-2 py-1"
            : "flex flex-col gap-2 p-3 px-4"
        }
      >
        <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-0.5">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-[13px]">
            <IconComponent
              className={
                SEVERITY_COLOR_CLASS[alert.severity] || "text-text-secondary"
              }
              size={14}
            />
            <span
              className={`capitalize ${SEVERITY_COLOR_CLASS[alert.severity] || "text-text-secondary"}`}
            >
              {alert.severity}
            </span>
            <span className="text-text-secondary">&middot;</span>
            <span
              className={
                SEVERITY_COLOR_CLASS[alert.severity] || "text-text-secondary"
              }
            >
              {meta.title}
            </span>
          </div>
          <div
            className="whitespace-nowrap font-mono text-[11px] text-text-secondary"
            hidden={condensed}
          >
            {new Date(alert.timestamp).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
              hourCycle: "h23",
            })}
          </div>
        </div>

        <div className="space-y-1 text-fg leading-snug [overflow-wrap:anywhere]">
          {alert.recovered && (
            <div className="text-text-secondary text-xs">
              Recovered during catch-up
            </div>
          )}
          {alert.guardrail && (
            <div className="font-heading font-semibold">
              {alert.guardrail.name}
            </div>
          )}
          <div
            className={condensed ? "text-xs leading-4" : "text-[13px]"}
            data-alert-reason=""
          >
            {alert.surfaceReason || alert.message || alert.title}
          </div>
        </div>

        {!condensed && alert.suggestion && (
          <div className="mt-1 flex items-start gap-1.5 rounded-[3px] bg-accent-muted px-2 py-1.5 font-medium text-fg text-xs">
            <Lightbulb className="mt-[1px] shrink-0" size={13} />
            <span className="leading-snug">{alert.suggestion}</span>
          </div>
        )}

        <div className="mt-1 flex flex-row items-center justify-between">
          {onToggleExpand && (
            <button
              aria-expanded={isExpanded}
              className="flex items-center gap-1 text-text-secondary text-xs transition-colors hover:text-fg"
              onClick={() => onToggleExpand(alert.id)}
              type="button"
            >
              {isExpanded ? "Hide details" : "Details"}
              <ChevronDown
                className={`transform transition-transform ${isExpanded ? "rotate-180" : ""}`}
                size={14}
              />
            </button>
          )}

          <span className="inline-flex items-center gap-1 text-[11px] text-text-secondary">
            {alert.routing === "personal" ? (
              <>
                <Lock size={11} />
                Only you
              </>
            ) : (
              <>
                <Users size={12} />
                Team
              </>
            )}
          </span>
          {!isHistoryView && onDismiss && (
            <button
              className="flex items-center gap-1 text-text-secondary text-xs transition-colors hover:text-fg"
              onClick={onDismiss}
              type="button"
            >
              Dismiss <X size={14} />
            </button>
          )}
        </div>

        {isExpanded && <AlertDetails alert={alert} />}
      </div>
    </div>
  );
}

function AlertDetails({ alert }: { alert: MeetingAlert }) {
  return (
    <div className="fade-in slide-in-from-top-1 mt-2 flex animate-in flex-col gap-3 border-border border-t pt-3 duration-fast">
      {alert.evidence?.utterance && (
        <div className="whitespace-pre-wrap border-border border-l pl-3 font-mono text-text-secondary text-xs">
          "{alert.evidence.utterance}"
        </div>
      )}

      {alert.guardrail && (
        <div className="text-xs">
          {alert.guardrail.scope === "client"
            ? "Client rule"
            : "Organization rule"}{" "}
          · {alert.guardrail.severity}
        </div>
      )}
      {alert.evidence?.reasoning && !alert.grouped && (
        <div className="text-fg text-xs">{alert.evidence.reasoning}</div>
      )}

      <div className="flex items-center gap-2 text-text-secondary text-xs">
        {alert.routing === "shared" ? (
          <>
            <Users size={12} /> Shared with team
          </>
        ) : (
          <>
            <User size={12} /> Personal alert
          </>
        )}
      </div>
    </div>
  );
}
