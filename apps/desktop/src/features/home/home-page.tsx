import {
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  CircleCheck,
  ClockAlert,
  NotebookText,
  Search,
  Sunrise,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useOutletContext } from "react-router-dom";
import { defaultAppearance, readAppearance } from "../auth/appearance";
import { useAuthSession } from "../auth/use-session";
import { useClients } from "../clients/use-clients";
import { TeamInvites } from "../org-invites/team-invites";
import { useOrg } from "../orgs/use-org";
import { Agenda, MeetingPill, meetingTime } from "./dashboard-meetings";
import {
  FollowUps,
  type QueueKind,
  Recaps,
  TaskQueueDialog,
} from "./dashboard-queues";
import { HomeDialog } from "./home-dialog";
import { MeetingHistory } from "./meeting-history";
import type { HomeData } from "./types";
import { useWorkspaceSidebar } from "./use-workspace-sidebar";
import { workspaceThemeStyle } from "./workspace-theme";
import "./workspace-appearance.css";
import "../settings/settings.css";
import { useHome } from "./use-home";
import { WorkspaceSidebar } from "./workspace-sidebar";

const dayFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
});
const fieldStyle =
  "w-full rounded-lg border border-(--workspace-line) bg-(--workspace-tint) px-3 py-2 text-sm";
const dialogButton =
  "rounded-lg bg-(--workspace-strong) px-3 py-1.5 font-semibold text-(color:--workspace-on-strong) text-xs hover:brightness-110 disabled:opacity-60";
const nameSeparator = /\s+/;

type Dialog = "search" | "invite" | QueueKind;

function greeting(hour: number) {
  if (hour < 12) {
    return "Good morning";
  }
  if (hour < 18) {
    return "Good afternoon";
  }
  return "Good evening";
}

function dashboardClock(timeZone?: string | null) {
  if (timeZone) {
    try {
      return {
        day: new Intl.DateTimeFormat(undefined, {
          weekday: "long",
          month: "long",
          day: "numeric",
          timeZone,
        }),
        time: new Intl.DateTimeFormat(undefined, {
          hour: "numeric",
          minute: "2-digit",
          timeZone,
        }),
        hour: new Intl.DateTimeFormat("en", {
          hour: "numeric",
          hourCycle: "h23",
          timeZone,
        }),
      };
    } catch {
      // Older profiles can contain a timezone that no longer resolves.
    }
  }
  return { day: dayFormatter, time: meetingTime };
}

function DashboardHeader({
  name,
  orgName,
  timezone,
  canManage,
  data,
  onSearch,
}: {
  name?: string;
  orgName: string;
  timezone?: string | null;
  canManage: boolean;
  data?: HomeData;
  onSearch: () => void;
}) {
  const [now, setNow] = useState(() => new Date());
  const clock = useMemo(() => dashboardClock(timezone), [timezone]);
  const next = data?.nextMeeting;
  const scheduled = next?.scheduledAt ? new Date(next.scheduledAt) : null;
  const minutes =
    scheduled && Math.ceil((scheduled.getTime() - now.getTime()) / 60_000);
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <header className="workspace-hero relative z-10 mb-3 rounded-[24px] @min-[620px]:p-5 p-4">
      <div aria-hidden className="workspace-hero-gradient" />
      <div className="flex flex-wrap-reverse items-end justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <div className="flex items-center gap-2 font-semibold text-xs">
            <Sunrise aria-hidden className="shrink-0" size={16} />
            <time className="min-w-0" dateTime={now.toISOString()}>
              {clock.day.format(now)} · {clock.time.format(now)}
            </time>
            <span className="truncate" title={orgName}>
              · {orgName}
            </span>
          </div>
          <h1 className="mt-2 break-words font-['Space_Grotesk'] font-semibold text-[clamp(1.7rem,5cqw,2.7rem)] leading-tight tracking-[-0.065em]">
            {greeting(
              clock.hour ? Number(clock.hour.format(now)) : now.getHours()
            )}
            {name ? `, ${name}` : ""}.
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            aria-label="Search"
            className="grid size-10 place-items-center rounded-full bg-white/80 hover:bg-white"
            onClick={onSearch}
            title={
              navigator.platform.startsWith("Mac")
                ? "Search (⌘K)"
                : "Search (Ctrl+K)"
            }
            type="button"
          >
            <Search size={17} />
          </button>
          <MeetingPill canManage={canManage} />
        </div>
      </div>
      {next && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
          <Link
            className="font-bold underline underline-offset-4"
            to={`/meetings/${next.id}/brief`}
          >
            Open meeting brief
          </Link>
          <ArrowRight aria-hidden size={15} />
          <span className="min-w-0 truncate" title={next.title}>
            {next.title}
          </span>
          {minutes !== null && minutes > 0 && minutes <= 60 && (
            <span>in {minutes} min</span>
          )}
        </div>
      )}
      {data && <Overview data={data} />}
    </header>
  );
}

function Overview({ data }: { data: HomeData }) {
  const stats = [
    {
      label: "Recent recaps",
      value: data.recentActivity.length,
      Icon: NotebookText,
      target: "home-recaps",
      color: "bg-white/80",
    },
    {
      label: "Due in 7 days",
      value: data.dueTasks?.total,
      Icon: CircleCheck,
      target: "home-followups",
      color: "bg-[#e1f8f0]/85",
    },
    {
      label: "Meetings today",
      value: data.todayMeetingCount ?? data.todayMeetings.length,
      Icon: CalendarDays,
      target: "home-agenda",
      color: "bg-[#e8eaff]/90",
    },
    {
      label: "Overdue",
      value: data.overdueTasks?.total,
      Icon: ClockAlert,
      target: "home-overdue",
      color: "bg-[#fff0df]/95",
    },
  ];
  return (
    <div className="mt-5 grid @min-[640px]:grid-cols-4 grid-cols-2 gap-2.5">
      {stats.map(({ label, value, Icon, target, color }) => (
        <a
          className={`group grid min-w-0 content-between gap-3 rounded-[17px] border border-white/85 p-3 hover:bg-white ${color}`}
          href={`#${target}`}
          key={target}
        >
          <span className="flex items-center gap-1.5 font-semibold text-xs">
            <Icon aria-hidden className="shrink-0" size={15} />
            {label}
          </span>
          <span className="flex flex-wrap items-center justify-between gap-1">
            <strong className="font-['Space_Grotesk'] font-semibold text-[30px] tabular-nums leading-none tracking-[-0.06em]">
              {value ?? "—"}
            </strong>
            <span className="grid size-7 place-items-center rounded-full bg-white group-hover:bg-(--workspace-tint)">
              <ArrowUpRight aria-hidden size={16} />
            </span>
          </span>
        </a>
      ))}
    </div>
  );
}

function WorkspaceSearch({
  clients,
  data,
  onClose,
}: {
  clients: { id: string; name: string }[];
  data?: HomeData;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const meetings = new Map(
    (data?.todayMeetings ?? []).map((meeting) => [meeting.id, meeting])
  );
  if (data?.nextMeeting && !meetings.has(data.nextMeeting.id)) {
    const next = data.nextMeeting;
    meetings.set(next.id, { ...next, status: "SCHEDULED" });
  }
  const results = [
    ...clients.map((client) => ({
      name: client.name,
      context: "Client",
      to: `/clients/${client.id}`,
    })),
    ...Array.from(meetings.values(), (meeting) => ({
      name: meeting.title,
      context: meeting.client.name,
      to: `/meetings/${meeting.id}/brief`,
    })),
    ...(data?.recentActivity ?? []).map((meeting) => ({
      name: meeting.title,
      context: meeting.client.name,
      to: `/meeting-post/${meeting.id}`,
    })),
  ].filter((entry) =>
    `${entry.name} ${entry.context}`
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  );
  return (
    <HomeDialog onClose={onClose} title="Search">
      <input
        aria-label="Search clients and meetings"
        className={fieldStyle}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search clients and meetings"
        type="search"
        value={query}
      />
      <div aria-live="polite" className="mt-2 max-h-60 overflow-y-auto">
        {results.map((entry) => (
          <Link
            className="flex items-center justify-between gap-2 rounded-lg px-2 py-2 text-sm hover:bg-(--workspace-tint)"
            key={entry.to}
            onClick={onClose}
            to={entry.to}
          >
            <span className="break-words">{entry.name}</span>
            <span className="text-(color:--workspace-secondary) text-xs">
              {entry.context}
            </span>
          </Link>
        ))}
        {!results.length && (
          <p className="text-(color:--workspace-secondary) p-2 text-xs">
            No matching clients or meetings.
          </p>
        )}
      </div>
    </HomeDialog>
  );
}

export function HomePage({ meetings = false }: { meetings?: boolean }) {
  const signOut = useOutletContext<() => Promise<void>>();
  const { user } = useAuthSession();
  const canManage = user?.role === "OWNER" || user?.role === "ADMIN";
  const organization = useOrg(user?.orgId);
  const clients = useClients();
  const home = useHome(!meetings);
  const [dialog, setDialog] = useState<Dialog>();
  const { sidebarCollapsed, toggleSidebar } = useWorkspaceSidebar();

  const activeClients =
    clients.data?.filter((client) => client.status === "ACTIVE") ?? [];

  useEffect(() => {
    function openSearch(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (meetings) {
          document.getElementById("meeting-search")?.focus();
          return;
        }
        setDialog("search");
      }
    }
    window.addEventListener("keydown", openSearch);
    return () => window.removeEventListener("keydown", openSearch);
  }, [meetings]);

  const data = home.data;
  const { hash, key, state } = useLocation();
  const dashboard = useRef<HTMLDivElement>(null);
  const hasDashboard = Boolean(data);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reopening the same anchor should scroll there again.
  useEffect(() => {
    const pane = dashboard.current;
    if (!pane) {
      return;
    }
    if (!hash) {
      pane.scrollTop = 0;
      return;
    }
    if (hasDashboard && hash.startsWith("#home-")) {
      const target = document.getElementById(hash.slice(1));
      if (target && pane.contains(target)) {
        pane.scrollTop +=
          target.getBoundingClientRect().top - pane.getBoundingClientRect().top;
      }
    }
  }, [hasDashboard, hash, key]);
  const appearance = readAppearance()?.appearance ?? defaultAppearance;
  return (
    <div
      className="workspace-shell workspace-viewport font-['DM_Sans']"
      data-appearance-handoff={state?.appearanceHandoff || undefined}
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      style={workspaceThemeStyle(appearance)}
    >
      <WorkspaceSidebar
        canManage={canManage}
        clients={activeClients}
        collapsed={sidebarCollapsed}
        name={user?.name || "Account"}
        onInvite={() => setDialog("invite")}
        onSignOut={signOut}
        onToggle={toggleSidebar}
        orgImage={organization.data?.image}
        orgName={organization.data?.name ?? "Workspace"}
        profileImage={user?.image}
      />
      {meetings ? (
        <main className="settings-panel workspace-scroll">
          <div className="settings-content @container">
            <header className="settings-header relative z-10 flex flex-wrap items-center justify-between gap-3">
              <h1>Meetings</h1>
              <MeetingPill canManage={canManage} />
            </header>
            <MeetingHistory canManage={canManage} timezone={user?.timezone} />
          </div>
        </main>
      ) : (
        <main className="workspace-content workspace-main @container relative isolate rounded-l-[22px] pt-10">
          <div
            className="workspace-scroll dashboard-scroll px-3 pb-5 min-[760px]:px-4"
            ref={dashboard}
          >
            <DashboardHeader
              canManage={canManage}
              data={data}
              name={user?.name.trim().split(nameSeparator)[0]}
              onSearch={() => setDialog("search")}
              orgName={organization.data?.name ?? "Workspace"}
              timezone={user?.timezone}
            />
            {home.isPending && (
              <p
                className="text-(color:--workspace-secondary) py-4 text-sm"
                role="status"
              >
                Loading your workspace…
              </p>
            )}
            {home.error && (
              <div
                className="text-(color:--workspace-warning-text) mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-(--workspace-warning-surface) p-3 text-sm"
                role="alert"
              >
                <span>
                  {data
                    ? "Could not refresh your dashboard."
                    : "Could not load your dashboard."}
                </span>
                <button
                  className={dialogButton}
                  onClick={() => home.refetch()}
                  type="button"
                >
                  Retry
                </button>
              </div>
            )}
            {data && (
              <div className="grid @min-[560px]:grid-cols-[minmax(0,1.9fr)_minmax(174px,1fr)] items-start gap-3 [&_section]:scroll-mt-10">
                <div className="grid min-w-0 gap-3">
                  <Recaps items={data.recentActivity} />
                  <FollowUps
                    commitments={data.openCommitments}
                    kind="upcoming"
                    onViewAll={() => setDialog("upcoming")}
                    queue={data.dueTasks}
                  />
                </div>
                <div className="grid min-w-0 gap-3">
                  <FollowUps
                    kind="overdue"
                    onViewAll={() => setDialog("overdue")}
                    queue={data.overdueTasks}
                  />
                  <Agenda canManage={canManage} data={data} />
                </div>
              </div>
            )}
          </div>
        </main>
      )}
      {dialog === "search" && (
        <WorkspaceSearch
          clients={activeClients}
          data={data}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog === "invite" && canManage && (
        <HomeDialog onClose={() => setDialog(undefined)} title="Team invites">
          <TeamInvites user={user} />
        </HomeDialog>
      )}
      {(dialog === "upcoming" || dialog === "overdue") && (
        <TaskQueueDialog kind={dialog} onClose={() => setDialog(undefined)} />
      )}
    </div>
  );
}
