import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, CircleAlert, CircleCheck, FileText } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../lib/api";
import { cx } from "../../lib/ui";
import { HomeDialog } from "./home-dialog";
import type {
  DashboardTask,
  OpenCommitmentItem,
  RecentActivityItem,
  TaskQueue,
} from "./types";

const date = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});
export const boardClass = "min-w-0 rounded-2xl border p-3.5";
const sectionTitle =
  "flex items-center gap-1.5 font-semibold text-sm [&>svg]:size-4 [&>svg]:text-[#42644e]";
const moreClass =
  "rounded-lg px-2 py-1 font-semibold text-[#28583f] text-xs hover:bg-white/70";
const emptyClass = "py-2 text-[#59665d] text-xs";

export function Recaps({ items }: { items: RecentActivityItem[] }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section
      className={cx(boardClass, "border-[#e7ebe2] bg-white")}
      id="home-recaps"
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h2 className={sectionTitle}>
          <FileText /> Recent recaps
        </h2>
        {items.length > 3 && (
          <button
            aria-expanded={expanded}
            className={moreClass}
            onClick={() => setExpanded(!expanded)}
            type="button"
          >
            {expanded ? "Show fewer" : `View all ${items.length}`}
          </button>
        )}
      </div>
      <div className="grid gap-1.5">
        {items.slice(0, expanded ? items.length : 3).map((meeting) => (
          <Link
            className="flex items-center gap-2 rounded-xl bg-[#f5f7f2] p-2 hover:bg-[#eaf0e7]"
            key={meeting.id}
            to={`/meeting-post/${meeting.id}`}
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[#dfece1] text-[#315a45]">
              <FileText size={15} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block break-words font-semibold text-[13px]">
                {meeting.title}
              </span>
              <span className="block text-[#59665d] text-[11px]">
                {[
                  meeting.client.name,
                  meeting.endedAt && date.format(new Date(meeting.endedAt)),
                  `${meeting.tasksCreated} tasks`,
                  `${meeting.decisionsExtracted} decisions`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <span className="rounded-full bg-[#25382a] px-2.5 py-1 font-semibold text-[11px] text-white">
              Review
            </span>
          </Link>
        ))}
        {items.length === 0 && (
          <p className={emptyClass}>Meeting recaps will appear here.</p>
        )}
      </div>
    </section>
  );
}

function TaskRow({ task, overdue }: { task: DashboardTask; overdue: boolean }) {
  return (
    <Link
      className={cx(
        "flex items-center gap-2 px-2 py-2 hover:bg-[#edf2e9]",
        overdue
          ? "rounded-lg bg-[#fffcf6]"
          : "border-[#edf0e9] border-b last:border-b-0"
      )}
      to={
        task.meeting
          ? `/meeting-post/${task.meeting.id}`
          : `/clients/${task.client.id}`
      }
    >
      <ArrowUpRight
        aria-hidden="true"
        className="size-3 shrink-0 text-[#52715d]"
      />
      <span className="min-w-0 flex-1">
        <span className="block break-words font-semibold text-[13px]">
          {task.title}
        </span>
        <span className="block text-[#59665d] text-[11px]">
          {task.client.name}
          {task.meeting ? ` · ${task.meeting.title}` : ""}
        </span>
      </span>
      {task.dueAt && (
        <time
          className={cx(
            "shrink-0 text-[11px]",
            overdue ? "text-[#80541c]" : "text-[#536258]"
          )}
          dateTime={task.dueAt}
        >
          {date.format(new Date(task.dueAt))}
        </time>
      )}
    </Link>
  );
}

export type QueueKind = "upcoming" | "overdue";

export function FollowUps({
  commitments,
  kind,
  onViewAll,
  queue,
}: {
  commitments?: OpenCommitmentItem[];
  kind: QueueKind;
  onViewAll: () => void;
  queue?: TaskQueue;
}) {
  const overdue = kind === "overdue";
  return (
    <section
      className={cx(
        boardClass,
        overdue
          ? "border-[#ead9bb] bg-linear-to-br from-[#faefd9] to-[#f3dfbc]"
          : "border-[#e7ebe2] bg-white"
      )}
      id={overdue ? "home-overdue" : "home-followups"}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className={sectionTitle}>
          {overdue ? <CircleAlert /> : <CircleCheck />}
          {overdue ? "Overdue" : "Follow-ups"}
        </h2>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {!overdue && (
            <span className="text-[#526257] text-[11px]">Next 7 days</span>
          )}
          {queue && queue.total > queue.items.length && (
            <button className={moreClass} onClick={onViewAll} type="button">
              View all {queue.total}
            </button>
          )}
        </div>
      </div>
      <div className={cx("grid", overdue && "gap-1.5")}>
        {queue?.items.map((task) => (
          <TaskRow key={task.id} overdue={overdue} task={task} />
        ))}
        {!queue && <p className={emptyClass}>Task totals are unavailable.</p>}
        {queue?.total === 0 && (
          <p className={emptyClass}>
            {overdue
              ? "No overdue tasks."
              : "No assigned tasks due in the next 7 days."}
          </p>
        )}
      </div>
      {Boolean(commitments?.length) && (
        <details className="mt-2 border-[#e9eee5] border-t pt-2">
          <summary className="cursor-pointer font-semibold text-[#28583f] text-xs">
            Recent commitments
          </summary>
          {commitments?.map((item) => (
            <Link
              className="my-1 block rounded px-2 py-1 text-xs hover:bg-[#edf2e9]"
              key={item.id}
              to={
                item.meetingId
                  ? `/meeting-post/${item.meetingId}`
                  : `/clients/${item.client.id}`
              }
            >
              {item.content}{" "}
              <span className="text-[#59665d]">· {item.client.name}</span>
            </Link>
          ))}
        </details>
      )}
    </section>
  );
}

export function TaskQueueDialog({
  kind,
  onClose,
}: {
  kind: QueueKind;
  onClose: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const { data, error, isPending } = useQuery({
    queryKey: ["home", "tasks", kind, offset],
    queryFn: () =>
      api.get<TaskQueue>(`/home/tasks?queue=${kind}&offset=${offset}`),
  });
  return (
    <HomeDialog
      onClose={onClose}
      title={
        kind === "overdue" ? "Overdue tasks" : "Tasks due in the next 7 days"
      }
    >
      {isPending && <p role="status">Loading tasks…</p>}
      {error && <p role="alert">Could not load tasks. {error.message}</p>}
      {data?.items.map((task) => (
        <TaskRow key={task.id} overdue={kind === "overdue"} task={task} />
      ))}
      {data?.items.length === 0 && (
        <p className={emptyClass}>No tasks on this page.</p>
      )}
      {(offset > 0 ||
        Boolean(
          data &&
            offset + data.items.length < data.total &&
            data.items.length > 0
        )) && (
        <div className="mt-3 flex justify-between gap-2">
          <button
            className={moreClass}
            disabled={offset === 0 || isPending}
            onClick={() => setOffset(Math.max(0, offset - 20))}
            type="button"
          >
            Previous
          </button>
          <button
            className={moreClass}
            disabled={
              !data?.items.length || offset + data.items.length >= data.total
            }
            onClick={() => setOffset(offset + 20)}
            type="button"
          >
            Next
          </button>
        </div>
      )}
    </HomeDialog>
  );
}
