import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ArrowUpRight,
  CalendarDays,
  FileText,
  Search,
  Trash2,
  Video,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../lib/api";
import { cx } from "../../lib/ui";
import { useWindowVisible } from "../../lib/use-window-visible";
import { useAuthSession } from "../auth/use-session";
import { useActiveSessions } from "../meetings/use-active-sessions";
import { meetingHeaderOptions } from "../meetings/use-meeting";
import type { Meeting } from "../meetings/use-meetings";
import { settingsAction } from "../settings/settings-styles";
import { HomeDialog } from "./home-dialog";

const filters = [
  ["ENDED", "History"],
  ["SCHEDULED", "Scheduled"],
  ["LIVE", "Live"],
  ["CANCELLED", "Cancelled"],
] as const;
type Entry = Meeting & {
  startedAt: string | null;
  endedAt: string | null;
  canReview?: boolean;
  _count: { tasks: number; decisions: number; participants: number };
};
const size = 20;
const secondary = "text-(color:--workspace-secondary) text-xs";
const action =
  "rounded-lg px-3 py-2 font-semibold text-xs hover:bg-(--workspace-hover)";

function useHistory(
  status: Meeting["status"],
  search: string,
  clientId?: string
) {
  const visible = useWindowVisible();
  const refresh = status === "LIVE" ? 10_000 : 120_000;
  return useInfiniteQuery({
    queryKey: ["meetings", "history", status, search, clientId],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({
        status,
        search,
        offset: String(pageParam),
        limit: String(size + 1),
      });
      if (clientId) {
        params.set("clientId", clientId);
      }
      return api.get<Entry[]>(`/meetings?${params}`, { signal });
    },
    getNextPageParam: (last, _, offset) =>
      last.length > size ? offset + size : undefined,
    staleTime: refresh,
    refetchInterval: visible ? refresh : false,
    refetchOnWindowFocus: true,
  });
}

function DeleteMeeting({ entry, close }: { entry: Entry; close: () => void }) {
  const cache = useQueryClient();
  const deletion = useMutation({
    mutationFn: () => api.delete(`/meetings/${entry.id}`),
    onSuccess: async () => {
      for (const key of [
        "meetings",
        "meeting-insights",
        "meeting-transcript",
        "processing-status",
        "brief-versions",
        "transcript-block",
        "transcript-preview",
        "transcript-results",
      ]) {
        cache.removeQueries({ queryKey: [key, entry.id] });
      }
      await Promise.all(
        ["meetings", "home", "client"].map((key) =>
          cache.invalidateQueries({ queryKey: [key] })
        )
      );
      close();
    },
  });
  return (
    <HomeDialog
      onClose={() => {
        if (!deletion.isPending) {
          close();
        }
      }}
      title="Delete meeting?"
    >
      <p className="break-words text-sm">
        Permanently delete <strong>{entry.title}</strong> from this workspace?
        Its briefs, transcript and saved utterances will be deleted for
        everyone. Client tasks and decisions will stay.
      </p>
      {deletion.error && (
        <p className="mt-3 text-red-700 text-sm" role="alert">
          {deletion.error.message}
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button
          className={action}
          disabled={deletion.isPending}
          onClick={close}
          type="button"
        >
          Cancel
        </button>
        <button
          className="rounded-lg bg-red-700 px-3 py-2 font-semibold text-white text-xs hover:bg-red-800 disabled:opacity-60"
          disabled={deletion.isPending}
          onClick={() => deletion.mutate()}
          type="button"
        >
          {deletion.isPending ? "Deleting…" : "Delete meeting"}
        </button>
      </div>
    </HomeDialog>
  );
}

function dateFormat(timezone?: string | null) {
  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  };
  try {
    return new Intl.DateTimeFormat(undefined, {
      ...options,
      timeZone: timezone || undefined,
    });
  } catch {
    return new Intl.DateTimeFormat(undefined, options);
  }
}

function details(entry: Entry, fmt: Intl.DateTimeFormat) {
  const { startedAt, endedAt, scheduledAt, createdAt, _count } = entry;
  const date = startedAt || scheduledAt || endedAt || createdAt;
  const duration =
    startedAt && endedAt
      ? Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 60_000)
      : 0;
  return [
    entry.client?.name,
    fmt.format(new Date(date)),
    duration > 0 && `${duration} min`,
    _count.participants > 0 &&
      `${_count.participants} attendee${_count.participants === 1 ? "" : "s"}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function MeetingRow({
  entry,
  fmt,
  onDelete,
  sessionId,
}: {
  entry: Entry;
  fmt: Intl.DateTimeFormat;
  onDelete?: () => void;
  sessionId?: string;
}) {
  const viewer = useAuthSession().user;
  const cache = useQueryClient();
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function cancelPrefetch() {
    clearTimeout(hover.current);
  }
  useEffect(() => () => clearTimeout(hover.current), []);
  function planPrefetch() {
    cancelPrefetch();
    hover.current = setTimeout(
      () => cache.prefetchQuery(meetingHeaderOptions(entry.id, viewer)),
      150
    );
  }
  const { title, status, _count } = entry;
  const ended = status === "ENDED";
  const canReview = ended && entry.canReview !== false;
  const Icon = ended ? FileText : CalendarDays;
  const content = (
    <>
      <span className="text-(color:--workspace-link) @min-[420px]:grid hidden size-10 shrink-0 place-items-center rounded-xl bg-(--workspace-tint)">
        <Icon size={18} />
      </span>
      <span className="min-w-0 flex-1 basis-36">
        <span className="block break-words font-semibold text-sm">{title}</span>
        <span className={cx(secondary, "mt-1 block break-words")}>
          {details(entry, fmt)}
        </span>
      </span>
      {canReview && (
        <span className={cx(secondary, "@min-[660px]:block hidden")}>
          {_count.tasks} task{_count.tasks === 1 ? "" : "s"} ·{" "}
          {_count.decisions} decision{_count.decisions === 1 ? "" : "s"}
        </span>
      )}
    </>
  );
  const row =
    "flex min-w-0 flex-1 flex-wrap items-center gap-3 rounded-xl px-2 py-3";
  return (
    <li className="flex items-center gap-1 border-(--workspace-line) border-b border-dashed py-1 last:border-0">
      {status === "CANCELLED" || (ended && !canReview) ? (
        <div className={row}>{content}</div>
      ) : (
        <Link
          className={cx(row, "group hover:bg-(--workspace-row)")}
          onPointerEnter={planPrefetch}
          onPointerLeave={cancelPrefetch}
          state={{ meetingTitle: title, clientName: entry.client?.name }}
          to={meetingPath(entry, sessionId)}
        >
          {content}
          <span
            className={cx(
              settingsAction,
              "gap-1.5 group-hover:bg-(--workspace-tint)"
            )}
          >
            {
              {
                ENDED: "Post-meeting brief",
                LIVE: "Join meeting",
                SCHEDULED: "Meeting brief",
              }[status]
            }{" "}
            <ArrowUpRight size={14} />
          </span>
        </Link>
      )}
      {onDelete && (status === "SCHEDULED" || status === "CANCELLED") && (
        <button
          aria-label={`Delete ${title}`}
          className="text-(color:--workspace-secondary) grid size-8 shrink-0 place-items-center rounded-lg hover:bg-red-50 hover:text-red-700"
          onClick={onDelete}
          title="Delete meeting"
          type="button"
        >
          <Trash2 size={15} />
        </button>
      )}
    </li>
  );
}

function meetingPath(entry: Entry, sessionId?: string) {
  if (entry.status === "ENDED") {
    return `/meeting-post/${entry.id}`;
  }
  if (entry.status === "LIVE") {
    return sessionId
      ? `/meetings/join?sessionId=${encodeURIComponent(sessionId)}`
      : "/meetings/join";
  }
  return `/meetings/${entry.id}/brief`;
}

const empty = {
  ENDED: "Completed meetings and their briefs will appear here.",
  LIVE: "No meetings are live right now.",
  SCHEDULED: "No meetings scheduled.",
  CANCELLED: "No cancelled meetings.",
};
export function MeetingHistory({
  canManage,
  clientId,
  timezone,
}: {
  canManage: boolean;
  clientId?: string;
  timezone?: string | null;
}) {
  const [status, setStatus] = useState<Meeting["status"]>("ENDED");
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [target, setTarget] = useState<Entry>();
  useEffect(() => {
    const timer = setTimeout(() => setSearch(input.trim()), 220);
    return () => clearTimeout(timer);
  }, [input]);
  const history = useHistory(status, search, clientId);
  const sessions = useActiveSessions(status === "LIVE");
  const entries =
    history.data?.pages.flatMap((page) => page.slice(0, size)) ?? [];
  const fmt = useMemo(() => dateFormat(timezone), [timezone]);
  return (
    <>
      <section
        aria-label={clientId ? "Client meetings" : "Workspace meetings"}
        className="border-(--workspace-line) border-t border-dashed"
      >
        <div className="sticky top-0 z-[1] flex flex-wrap items-center justify-between gap-3 bg-(--workspace-card) py-2">
          <div className="@min-[332px]:flex grid @min-[332px]:w-auto w-full grid-cols-2 gap-1">
            {filters.map(([value, label]) => (
              <button
                aria-pressed={status === value}
                className={cx(
                  action,
                  "aria-pressed:text-(color:--workspace-on-strong) aria-pressed:bg-(--workspace-strong)"
                )}
                key={value}
                onClick={() => setStatus(value)}
                type="button"
              >
                {label}
              </button>
            ))}
          </div>
          <label
            className="flex min-w-0 @min-[620px]:max-w-64 flex-1 basis-52 items-center gap-2 rounded-xl border border-(--field-border) px-3 py-2"
            data-field-focus
          >
            <Search size={15} />
            <input
              aria-label="Search by meeting or client"
              className="min-w-0 flex-1 bg-transparent text-xs"
              id="meeting-search"
              maxLength={255}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Search by meeting or client"
              type="search"
              value={input}
            />
          </label>
        </div>
        {history.isPending && (
          <p className="py-8 text-center text-sm" role="status">
            Loading meetings…
          </p>
        )}
        {history.isSuccess && !entries.length && (
          <div
            className="grid justify-items-center gap-3 py-12 text-center text-sm"
            role="status"
          >
            <Video size={22} />
            {search ? "No matches in this view." : empty[status]}
            {search && (
              <button
                className={action}
                onClick={() => setInput("")}
                type="button"
              >
                Clear search
              </button>
            )}
          </div>
        )}
        <ul>
          {entries.map((entry) => (
            <MeetingRow
              entry={entry}
              fmt={fmt}
              key={entry.id}
              onDelete={canManage ? () => setTarget(entry) : undefined}
              sessionId={
                sessions.data?.find((s) => s.meetingId === entry.id)?.sessionId
              }
            />
          ))}
        </ul>
        {history.error ? (
          <p className="text-center text-sm" role="alert">
            Couldn’t load meetings.{" "}
            <button
              className={action}
              onClick={() =>
                history.isFetchNextPageError
                  ? history.fetchNextPage()
                  : history.refetch()
              }
              type="button"
            >
              Retry
            </button>
          </p>
        ) : (
          history.hasNextPage && (
            <button
              className={cx(action, "mx-auto block")}
              disabled={history.isFetching}
              onClick={() => history.fetchNextPage()}
              type="button"
            >
              Load more meetings
            </button>
          )
        )}
      </section>
      {target && (
        <DeleteMeeting close={() => setTarget(undefined)} entry={target} />
      )}
    </>
  );
}
