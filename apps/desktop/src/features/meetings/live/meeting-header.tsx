import { Bell, BellOff, PhoneOff, UserCog } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { cx } from "../../../lib/ui";
import { LiveAvatar } from "./live-avatar";
import { LiveActions } from "./live-workspace";
import type { LiveParticipant } from "./types";

function formatElapsed(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const hours = h ? `${String(h).padStart(2, "0")}:` : "";
  return `${hours}${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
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
  onToggleNameCustomization: () => void | Promise<void>;
  participants: LiveParticipant[];
  startedAtMs: number;
}

export function MeetingHeader({
  participants,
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
  const actions = useContext(LiveActions);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const previous = useRef({ allowNameCustomization, alertsMuted });
  useEffect(() => {
    let message = "";
    if (previous.current.allowNameCustomization !== allowNameCustomization) {
      message = allowNameCustomization
        ? "New participants can choose a display name"
        : "New participants will use their account name";
    } else if (previous.current.alertsMuted !== alertsMuted) {
      message = alertsMuted ? "Alerts muted" : "Alerts enabled";
    }
    previous.current = { allowNameCustomization, alertsMuted };
    if (!message) {
      return;
    }
    setFeedback(message);
    const timer = window.setTimeout(() => setFeedback(""), 2400);
    return () => window.clearTimeout(timer);
  }, [allowNameCustomization, alertsMuted]);
  const idleLabel = isHost ? "Capture inactive" : "In meeting";
  const [elapsedMs, setElapsedMs] = useState(() =>
    Math.max(0, Date.now() - startedAtMs)
  );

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
        <span className="live-client-mark">
          {import.meta.env.VITE_UI_PREVIEW && clientName === "Atlas Labs" ? (
            <svg aria-hidden="true" height="26" viewBox="0 0 30 30" width="26">
              <path
                d="M1 26 13 4h6L7 26zm10 0 9-17 9 17h-6l-3-6-3 6z"
                fill="currentColor"
              />
            </svg>
          ) : (
            clientName.slice(0, 2).toUpperCase()
          )}
        </span>
        <div className="min-w-0">
          <p className="truncate text-fg-muted text-xs">{clientName}</p>
          <h1 className="truncate text-fg">{meetingTitle}</h1>
        </div>
      </div>

      <time
        className="relative z-[1] shrink-0 font-mono text-[12px] text-fg-muted tabular-nums"
        dateTime={`PT${Math.floor(elapsedMs / 1000)}S`}
      >
        <LiveIndicator isActive={isStreamActive} />
        <span className="font-semibold">
          {isStreamActive ? "Live" : idleLabel}
        </span>
        {formatElapsed(elapsedMs)}
      </time>

      <div className="relative z-[1] flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        <button
          aria-controls="live-context"
          aria-label="People"
          className="live-people"
          onClick={() => actions?.openPanel("People")}
          title="Manage participants"
          type="button"
        >
          {participants.slice(0, 4).map((person) => (
            <LiveAvatar key={person.id} name={person.name} />
          ))}
          {participants.length === 0 && "People"}
          {participants.length > 4 && `+${participants.length - 4}`}
        </button>
        {feedback && (
          <span className="live-setting-feedback" role="status">
            {feedback}
          </span>
        )}
        {isHost && (
          <button
            aria-busy={saving}
            aria-label={
              allowNameCustomization
                ? "Disable name customization"
                : "Enable name customization"
            }
            aria-pressed={allowNameCustomization}
            className={ghostButtonClass}
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onToggleNameCustomization();
              } finally {
                setSaving(false);
              }
            }}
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
          aria-pressed={alertsMuted}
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
