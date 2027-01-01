import { CalendarClock, Ellipsis, LogIn, Video } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { cx } from "../../lib/ui";
import { useActiveSessions } from "../meetings/use-active-sessions";
import { useJoinMeeting } from "../meetings/use-join-meeting";
import { useStartSession } from "../meetings/use-start-session";
import { boardClass } from "./dashboard-queues";
import type { HomeData, TodayMeeting } from "./types";

export const meetingTime = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
const actions = {
  create: { label: "Create meeting", path: "/meetings/start", icon: Video },
  join: { label: "Join meeting", path: "/meetings/join", icon: LogIn },
} as const;

export function MeetingPill({ canManage }: { canManage: boolean }) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstOption = useRef<HTMLAnchorElement>(null);
  const action = canManage ? actions.create : actions.join;
  const Icon = action.icon;

  useEffect(() => {
    if (!open) {
      return;
    }
    function closeOutside(event: Event) {
      if (
        event.target instanceof Node &&
        !wrapper.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    }
    function closeWithEscape(event: KeyboardEvent) {
      if (
        event.key === "Escape" &&
        wrapper.current?.contains(document.activeElement)
      ) {
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      }
    }
    firstOption.current?.focus();
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    document.addEventListener("keydown", closeWithEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
      document.removeEventListener("keydown", closeWithEscape);
    };
  }, [open]);

  return (
    <div className="relative mt-4 self-end" ref={wrapper}>
      <div className="flex overflow-hidden rounded-full border border-[var(--workspace-line,#adc9b1)] bg-linear-120 from-[var(--workspace-tint,#f3f8e8)] via-[var(--workspace-tint,#dcebd6)] to-[var(--workspace-tint,#c3dfc9)] text-[var(--workspace-secondary,#183f2f)] shadow-[inset_0_1px_1px_white,0_3px_12px_#224d2520]">
        <Link
          className="flex min-h-11 items-center gap-2 px-4 font-semibold text-[13px] hover:bg-[var(--workspace-hover,#ffffff73)] focus-visible:outline-offset-[-4px]"
          to={action.path}
        >
          <Icon size={16} />
          {action.label}
        </Link>
        <button
          aria-controls="home-meeting-actions"
          aria-expanded={open}
          aria-label="More meeting actions"
          className="relative grid w-11 place-items-center before:absolute before:inset-y-3 before:left-0 before:w-px before:bg-[#2d604c]/25 hover:bg-[var(--workspace-hover,#ffffff73)] focus-visible:outline-offset-[-4px]"
          onClick={() => setOpen(!open)}
          ref={trigger}
          type="button"
        >
          <Ellipsis size={18} />
        </button>
      </div>
      <div
        className="absolute right-0 bottom-full z-10 mb-2 w-46 rounded-xl border border-[var(--workspace-line,#dce6db)] bg-[var(--workspace-card,white)] p-1 shadow-lg"
        hidden={!open}
        id="home-meeting-actions"
      >
        {canManage && (
          <Link
            className="flex items-center gap-2 rounded-lg p-2 text-xs hover:bg-[var(--workspace-tint,#edf3eb)]"
            onClick={() => setOpen(false)}
            ref={firstOption}
            to={actions.create.path}
          >
            <Video size={15} />
            Create meeting
          </Link>
        )}
        <Link
          className="flex items-center gap-2 rounded-lg p-2 text-xs hover:bg-[var(--workspace-tint,#edf3eb)]"
          onClick={() => setOpen(false)}
          ref={canManage ? undefined : firstOption}
          to={actions.join.path}
        >
          <LogIn size={15} />
          Join meeting
        </Link>
      </div>
    </div>
  );
}

export function Agenda({
  data,
  canManage,
}: {
  data: HomeData;
  canManage: boolean;
}) {
  const navigate = useNavigate();
  const start = useStartSession();
  const join = useJoinMeeting();
  const sessions = useActiveSessions();
  const [expanded, setExpanded] = useState(false);
  const next = data.nextMeeting;
  const today = [...data.todayMeetings].sort(
    (a, b) => Number(b.status === "LIVE") - Number(a.status === "LIVE")
  );
  const meetings: TodayMeeting[] =
    today.length || !next ? today : [{ ...next, status: "SCHEDULED" }];

  async function enterMeeting(meeting: TodayMeeting, sessionId?: string) {
    try {
      const session = sessionId
        ? await join.mutateAsync({ sessionId })
        : await start.mutateAsync({ meetingId: meeting.id });
      navigate(`/meeting/${session.sessionId}/waiting-room`, {
        state: {
          role: "role" in session ? session.role : "host",
          websocketUrl: session.websocketUrl,
          clientName: meeting.client.name,
          meetingTitle: meeting.title,
          startedAt: Date.now(),
          allowNameCustomization: session.allowNameCustomization,
          meetingId: meeting.id,
        },
      });
    } catch {
      // The mutation error is rendered beside the schedule.
    }
  }

  return (
    <section
      className={cx(boardClass, "bg-[var(--workspace-tint,#e5efe3)]")}
      id="home-agenda"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 font-semibold text-sm">
          <CalendarClock
            className="text-[var(--workspace-secondary,#42644e)]"
            size={15}
          />{" "}
          Up next
        </h2>
        {meetings.length > 3 && (
          <button
            aria-expanded={expanded}
            className="font-semibold text-[var(--workspace-secondary,#28583f)] text-xs"
            onClick={() => setExpanded(!expanded)}
            type="button"
          >
            {expanded ? "Show fewer" : `View all ${meetings.length}`}
          </button>
        )}
      </div>
      {meetings.length === 0 && (
        <p className="py-2 text-[var(--workspace-secondary,#59665d)] text-xs">
          No upcoming meetings.
        </p>
      )}
      {meetings.slice(0, expanded ? meetings.length : 3).map((meeting) => {
        const active = sessions.data?.find(
          (session) => session.meetingId === meeting.id
        );
        const scheduled = meeting.status === "SCHEDULED";
        const date = meeting.scheduledAt && new Date(meeting.scheduledAt);
        return (
          <div
            className="flex items-start gap-2 border-[var(--workspace-line,#ccdecb)] border-b py-2 last:border-b-0"
            key={meeting.id}
          >
            <Video
              className="mt-0.5 shrink-0 text-[var(--workspace-secondary,#37664c)]"
              size={15}
            />
            <div className="min-w-0 flex-1">
              <Link
                className="block break-words font-semibold text-[13px] hover:underline"
                to={`/meetings/${meeting.id}/brief`}
              >
                {meeting.title}
              </Link>
              <p className="text-[11px] text-[var(--workspace-secondary,#526257)]">
                {[
                  active && "Live",
                  date && meetingTime.format(date),
                  meeting.client.name,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[var(--workspace-secondary,#28583f)] text-xs">
                <Link
                  className="hover:underline"
                  to={`/meetings/${meeting.id}/brief`}
                >
                  Open brief
                </Link>
                {(active || ((meeting.canStart ?? canManage) && scheduled)) && (
                  <button
                    className="font-semibold hover:underline disabled:opacity-55"
                    disabled={start.isPending || join.isPending}
                    onClick={() => enterMeeting(meeting, active?.sessionId)}
                    type="button"
                  >
                    {active ? "Join" : "Start"}
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}
      {(start.error || join.error) && (
        <p
          className="mt-2 text-[var(--workspace-warning-text,#802918)] text-xs"
          role="alert"
        >
          {(start.error ?? join.error)?.message}
        </p>
      )}
    </section>
  );
}
