import { CalendarDays, ListTodo } from "lucide-react";
import { Link } from "react-router-dom";
import { cx } from "../../lib/ui";
import { meetingTime } from "./dashboard-meetings";
import { boardClass } from "./dashboard-queues";
import type { HomeData } from "./types";

const dueDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});
const cardTitle = "flex items-center gap-2 font-semibold text-sm";
const previewRow =
  "flex min-h-8 items-center gap-2 border-(--workspace-line) border-t pt-2 font-semibold text-xs";
const previewTitle = "min-w-0 flex-1 break-words hover:underline";
const previewDate =
  "shrink-0 text-(color:--workspace-secondary) font-normal text-[11px]";

function Count({
  label,
  target,
  value,
  overdue,
}: {
  label: string;
  target: string;
  value?: number;
  overdue?: boolean;
}) {
  return (
    <a
      className={cx(
        "grid min-w-0 gap-1 rounded-lg px-2 py-1 hover:bg-(--workspace-hover)",
        overdue && value ? "text-(color:--workspace-warning-text)" : undefined
      )}
      href={`#${target}`}
    >
      <strong className="font-['Space_Grotesk'] font-semibold text-[38px] tabular-nums leading-none tracking-[-0.065em]">
        {value ?? "—"}
      </strong>
      <span className="text-xs">{label}</span>
    </a>
  );
}

export function DashboardOverview({ data }: { data: HomeData }) {
  const overdue = data.overdueTasks?.items[0];
  const meeting =
    data.todayMeetings.find((item) => item.status === "LIVE") ??
    data.nextMeeting ??
    data.todayMeetings.find((item) => item.status === "SCHEDULED");

  return (
    <section
      aria-label="Dashboard overview"
      className="grid @min-[460px]:grid-cols-2 gap-3"
    >
      <section className={cx(boardClass, "bg-(--workspace-card)")}>
        <h2 className={cardTitle}>
          <ListTodo aria-hidden="true" size={15} /> Follow-ups
        </h2>
        <div className="my-2 grid grid-cols-2 gap-2">
          <Count
            label="Due in 7 days"
            target="home-followups"
            value={data.dueTasks?.total}
          />
          <Count
            label="Overdue"
            overdue
            target="home-overdue"
            value={data.overdueTasks?.total}
          />
        </div>
        <div className={previewRow}>
          {overdue ? (
            <>
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-(--workspace-warning-text)"
              />
              <Link
                className={previewTitle}
                to={
                  overdue.meeting
                    ? `/meeting-post/${overdue.meeting.id}`
                    : `/clients/${overdue.client.id}`
                }
              >
                {overdue.title}
              </Link>
              {overdue.dueAt && (
                <time className={previewDate} dateTime={overdue.dueAt}>
                  {dueDate.format(new Date(overdue.dueAt))}
                </time>
              )}
            </>
          ) : (
            <span className={previewDate}>
              {data.overdueTasks?.total === 0
                ? "No overdue tasks"
                : "No overdue task preview"}
            </span>
          )}
        </div>
      </section>
      <section className={cx(boardClass, "workspace-schedule-summary")}>
        <h2 className={cardTitle}>
          <CalendarDays aria-hidden="true" size={15} /> Schedule
        </h2>
        <div className="my-2 grid grid-cols-2 gap-2">
          <Count
            label="Meetings today"
            target="home-agenda"
            value={data.todayMeetingCount ?? data.todayMeetings.length}
          />
          <Count
            label="Recent recaps"
            target="home-recaps"
            value={data.recentActivity.length}
          />
        </div>
        <div className={previewRow}>
          {meeting ? (
            <>
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-(--workspace-accent)"
              />
              <Link
                className={previewTitle}
                to={`/meetings/${meeting.id}/brief`}
              >
                {meeting.title}
              </Link>
              {meeting.scheduledAt && (
                <time className={previewDate} dateTime={meeting.scheduledAt}>
                  {meetingTime.format(new Date(meeting.scheduledAt))}
                </time>
              )}
            </>
          ) : (
            <span className={previewDate}>No upcoming meetings</span>
          )}
        </div>
      </section>
    </section>
  );
}
