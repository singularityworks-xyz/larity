import {
  ArrowUpRight,
  CalendarClock,
  ChevronDown,
  LogIn,
  Video,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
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
  const [hovered, setHovered] = useState(false);
  const [disclosed, setDisclosed] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const reduceMotion = useReducedMotion();
  const open = hovered || disclosed;
  const primary = canManage ? actions.create : actions.join;
  const alternate = canManage ? actions.join : actions.create;
  const PrimaryIcon = primary.icon;
  const AlternateIcon = alternate.icon;

  useEffect(() => {
    if (!open) {
      return;
    }
    function closeOutside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !wrapper.current?.contains(event.target)
      ) {
        setHovered(false);
        setDisclosed(false);
      }
    }
    function closeWithEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) {
        if (wrapper.current?.contains(document.activeElement)) {
          event.preventDefault();
          trigger.current?.focus();
        }
        setHovered(false);
        setDisclosed(false);
      }
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeWithEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeWithEscape);
    };
  }, [open]);

  return (
    <motion.div
      className="relative"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setDisclosed(false);
        }
      }}
      onHoverEnd={() => setHovered(false)}
      onHoverStart={() => setHovered(true)}
      ref={wrapper}
    >
      <div className="workspace-pill flex overflow-hidden rounded-full">
        <Link
          className="flex min-h-11 items-center gap-2 px-4 font-semibold text-[13px] hover:bg-white/15"
          to={primary.path}
        >
          <PrimaryIcon aria-hidden size={16} />
          {primary.label}
        </Link>
        <button
          aria-controls="home-meeting-actions"
          aria-expanded={open}
          aria-label="More meeting actions"
          className="relative grid w-10 place-items-center before:absolute before:inset-y-3 before:left-0 before:w-px before:bg-current/20 hover:bg-white/15"
          onClick={() => {
            setHovered(false);
            setDisclosed(!open);
          }}
          ref={trigger}
          type="button"
        >
          <ChevronDown aria-hidden size={15} />
        </button>
      </div>
      <div
        className={cx(
          "absolute top-full right-0 z-10 min-w-full pt-1.5",
          !open && "pointer-events-none"
        )}
        id="home-meeting-actions"
        inert={!open}
      >
        <motion.div
          animate={{
            opacity: open ? 1 : 0,
            scale: open || reduceMotion ? 1 : 0.96,
            y: open || reduceMotion ? 0 : -8,
          }}
          className="origin-top"
          initial={false}
          transition={{
            type: "spring",
            visualDuration: 0.21,
            bounce: 0.16,
            opacity: { duration: open ? 0.14 : 0.1, ease: "easeOut" },
          }}
        >
          <Link
            className="workspace-meeting-glass flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full px-3.5 font-semibold text-[13px]"
            onFocus={() => setDisclosed(true)}
            to={alternate.path}
          >
            <AlternateIcon aria-hidden className="shrink-0" size={16} />
            <span className="flex-1">{alternate.label}</span>
            <ArrowUpRight
              aria-hidden
              className="shrink-0 opacity-60"
              size={14}
            />
          </Link>
        </motion.div>
      </div>
    </motion.div>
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
      className={cx(boardClass, "bg-(--workspace-agenda)")}
      id="home-agenda"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 font-semibold text-sm">
          <CalendarClock
            className="text-(color:--workspace-secondary)"
            size={15}
          />{" "}
          Up next
        </h2>
        {meetings.length > 3 && (
          <button
            aria-expanded={expanded}
            className="text-(color:--workspace-link) font-semibold text-xs"
            onClick={() => setExpanded(!expanded)}
            type="button"
          >
            {expanded ? "Show fewer" : `View all ${meetings.length}`}
          </button>
        )}
      </div>
      {meetings.length === 0 && (
        <p className="text-(color:--workspace-secondary) py-2 text-xs">
          No upcoming meetings.
        </p>
      )}
      <div className={expanded ? "workspace-card-scroll" : undefined}>
        {meetings.slice(0, expanded ? meetings.length : 3).map((meeting) => {
          const active = sessions.data?.find(
            (session) => session.meetingId === meeting.id
          );
          const scheduled = meeting.status === "SCHEDULED";
          const date = meeting.scheduledAt && new Date(meeting.scheduledAt);
          return (
            <div
              className="flex items-start gap-2 border-(--workspace-line) border-b py-2 last:border-b-0"
              key={meeting.id}
            >
              <Video
                className="text-(color:--workspace-secondary) mt-0.5 shrink-0"
                size={15}
              />
              <div className="min-w-0 flex-1">
                <Link
                  className="block break-words font-semibold text-[13px] hover:underline"
                  to={`/meetings/${meeting.id}/brief`}
                >
                  {meeting.title}
                </Link>
                <p className="text-(color:--workspace-secondary) text-[11px]">
                  {[
                    active && "Live",
                    date && meetingTime.format(date),
                    meeting.client.name,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <div className="text-(color:--workspace-link) mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <Link
                    className="hover:underline"
                    to={`/meetings/${meeting.id}/brief`}
                  >
                    Open brief
                  </Link>
                  {(active ||
                    ((meeting.canStart ?? canManage) && scheduled)) && (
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
      </div>
      {(start.error || join.error) && (
        <p
          className="text-(color:--workspace-warning-text) mt-2 text-xs"
          role="alert"
        >
          {(start.error ?? join.error)?.message}
        </p>
      )}
    </section>
  );
}
