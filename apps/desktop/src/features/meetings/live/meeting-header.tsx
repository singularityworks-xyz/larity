import { Bell, BellOff, PhoneOff, UserCog } from "lucide-react";
import { useEffect, useState } from "react";
import { cx } from "../../../lib/ui";

function formatElapsed(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function LiveIndicator({ isActive }: { isActive: boolean }) {
  return (
    <span className="relative flex h-2 w-2 shrink-0 items-center justify-center">
      {isActive && (
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-75" />
      )}
      <span
        className={cx(
          "relative inline-flex h-1.5 w-1.5 rounded-full",
          isActive ? "bg-accent" : "bg-fg-subtle"
        )}
      />
    </span>
  );
}

interface MeetingHeaderProps {
  alertsMuted: boolean;
  allowNameCustomization: boolean;
  clientName: string;
  isEndingBusy: boolean;
  isHost: boolean;
  isStreamActive: boolean;
  meetingTitle: string;
  onEndMeeting: () => void;
  onMuteAlertsToggle: () => void;
  onToggleNameCustomization: () => void;
  startedAtMs: number;
}

export function MeetingHeader({
  clientName,
  meetingTitle,
  startedAtMs,
  isHost,
  isStreamActive,
  alertsMuted,
  isEndingBusy,
  allowNameCustomization,
  onMuteAlertsToggle,
  onEndMeeting,
  onToggleNameCustomization,
}: MeetingHeaderProps) {
  const idleLabel = isHost ? "Capture inactive" : "In meeting";
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const tick = () => setElapsedMs(Math.max(0, Date.now() - startedAtMs));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [startedAtMs]);

  const ghostButtonClass = cx(
    "flex h-7 w-7 items-center justify-center rounded-[5px]",
    "text-fg-subtle hover:bg-white/[0.05] hover:border hover:border-white/[0.06] transition-colors hover:text-fg"
  );

  return (
    <header className="live-header flex shrink-0 items-center gap-4 border-border border-b bg-bg px-4">
      <div className="relative z-[1] flex min-w-0 flex-1 items-center gap-2.5">
        <LiveIndicator isActive={isStreamActive} />
        <div className="min-w-0">
          <p className="truncate font-medium text-[10px] text-fg-subtle uppercase tracking-[0.06em]">
            {clientName}
          </p>
          <h1 className="truncate text-fg">{meetingTitle}</h1>
        </div>
      </div>

      <time
        className="relative z-[1] shrink-0 font-mono text-[12px] text-fg-muted tabular-nums"
        dateTime={`PT${Math.floor(elapsedMs / 1000)}S`}
      >
        <span className="mr-2 font-sans">
          {isStreamActive ? "Capturing audio" : idleLabel}
        </span>
        {formatElapsed(elapsedMs)}
      </time>

      <div className="relative z-[1] flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        {isHost && (
          <button
            aria-label={
              allowNameCustomization
                ? "Disable name customization"
                : "Enable name customization"
            }
            className={ghostButtonClass}
            onClick={onToggleNameCustomization}
            title={
              allowNameCustomization
                ? "Name customization on"
                : "Name customization off"
            }
            type="button"
          >
            <UserCog className="h-4 w-4" strokeWidth={1.5} />
          </button>
        )}
        <button
          aria-label={alertsMuted ? "Unmute alerts" : "Mute alerts"}
          className={ghostButtonClass}
          onClick={onMuteAlertsToggle}
          title={alertsMuted ? "Unmute alerts" : "Mute alerts"}
          type="button"
        >
          {alertsMuted ? (
            <BellOff className="h-4 w-4" strokeWidth={1.5} />
          ) : (
            <Bell className="h-4 w-4" strokeWidth={1.5} />
          )}
        </button>
        <button
          aria-busy={isEndingBusy}
          className={cx(
            "inline-flex items-center gap-1.5",
            "font-semibold text-[11px] transition-all duration-150",
            isHost
              ? "live-end disabled:opacity-50"
              : "live-control disabled:opacity-50"
          )}
          disabled={isEndingBusy}
          onClick={onEndMeeting}
          type="button"
        >
          <PhoneOff className="h-3.5 w-3.5" strokeWidth={1.5} />
          {isHost ? "End meeting" : "Leave"}
        </button>
      </div>
    </header>
  );
}
