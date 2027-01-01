import {
  CalendarDays,
  CircleAlert,
  CircleCheck,
  ListChecks,
  Search,
} from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";
import { Link, useLocation, useOutletContext } from "react-router-dom";
import { cx } from "../../lib/ui";
import {
  defaultAppearance,
  palettes,
  readAppearance,
} from "../auth/appearance";
import { useAuthSession } from "../auth/use-session";
import { useClients } from "../clients/use-clients";
import { useOrgInvites } from "../org-invites/use-org-invites";
import { useOrg } from "../orgs/use-org";
import { Agenda, MeetingPill, meetingTime } from "./dashboard-meetings";
import {
  FollowUps,
  type QueueKind,
  Recaps,
  TaskQueueDialog,
} from "./dashboard-queues";
import { HomeDialog } from "./home-dialog";
import type { HomeData } from "./types";
import "./workspace-appearance.css";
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

function greeting(date: Date) {
  const hour = date.getHours();
  if (hour < 12) {
    return "Good morning";
  }
  if (hour < 18) {
    return "Good afternoon";
  }
  return "Good evening";
}

function DashboardHeader({
  name,
  onSearch,
}: {
  name?: string;
  onSearch: () => void;
}) {
  const [now, setNow] = useState(() => new Date());
  const mac = navigator.platform.startsWith("Mac");
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <header className="mb-4">
      <time
        className="text-(color:--workspace-secondary) mb-1.5 flex items-center gap-1.5 text-xs tabular-nums"
        dateTime={now.toISOString()}
      >
        <CalendarDays size={14} />
        {dayFormatter.format(now)} · {meetingTime.format(now)}
      </time>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="break-words font-['Space_Grotesk'] font-medium text-[clamp(1.6rem,3.4vw,2.4rem)] leading-tight tracking-[-0.055em]">
          {greeting(now)}
          {name ? `, ${name}` : ""}.
        </h1>
        <button
          className="text-(color:--workspace-secondary) flex min-h-9 items-center gap-2 rounded-full border border-(--workspace-line) bg-(--workspace-card) px-3 text-xs hover:bg-(--workspace-tint)"
          onClick={onSearch}
          type="button"
        >
          <Search size={14} /> Search{" "}
          <kbd className="ml-2 rounded bg-(--workspace-tint) px-1.5 py-0.5 font-sans text-[10px]">
            {mac ? "⌘ K" : "Ctrl K"}
          </kbd>
        </button>
      </div>
    </header>
  );
}

function Overview({ data }: { data: HomeData }) {
  const stats = [
    {
      label: "Recent recaps",
      value: data.recentActivity.length,
      hint: "Open meeting outcomes",
      Icon: ListChecks,
      target: "home-recaps",
      color: "bg-(--workspace-card)",
    },
    {
      label: "Due in 7 days",
      value: data.dueTasks?.total,
      hint: "Assigned to you",
      Icon: CircleCheck,
      target: "home-followups",
      color: "bg-(--workspace-card)",
    },
    {
      label: "Overdue",
      value: data.overdueTasks?.total,
      hint: "Assigned to you",
      Icon: CircleAlert,
      target: "home-overdue",
      color: "workspace-warning",
    },
    {
      label: "Meetings today",
      value: data.todayMeetingCount ?? data.todayMeetings.length,
      hint: "Schedule and briefs",
      Icon: CalendarDays,
      target: "home-agenda",
      color: "workspace-feature",
    },
  ];
  return (
    <div className="mb-3 grid @min-[620px]:grid-cols-4 grid-cols-2 gap-2.5">
      {stats.map(({ label, value, hint, Icon, target, color }) => (
        <a
          className={cx(
            "workspace-stat grid min-w-0 gap-1 rounded-[14px] p-3",
            color
          )}
          href={`#${target}`}
          key={target}
        >
          <span className="flex items-start justify-between gap-1 font-semibold text-xs">
            {label}
            <Icon
              className="text-(color:--workspace-secondary) shrink-0"
              size={14}
            />
          </span>
          <strong className="font-['Space_Grotesk'] font-medium text-[34px] tabular-nums leading-none tracking-[-0.07em]">
            {value ?? "—"}
          </strong>
          <span className="text-(color:--workspace-secondary) text-[11px]">
            {hint}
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

function InviteDialog({
  onClose,
  user,
}: {
  onClose: () => void;
  user: unknown;
}) {
  const { createInvite, invitesQuery, revokeInvite } = useOrgInvites(user);
  const [feedback, setFeedback] = useState("");
  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setFeedback("Invite code copied.");
    } catch {
      setFeedback(`Copy this invite code: ${code}`);
    }
  }
  return (
    <HomeDialog onClose={onClose} title="Team invites">
      <button
        className={dialogButton}
        disabled={createInvite.isPending}
        onClick={() =>
          createInvite.mutate(
            { role: "MEMBER" },
            { onSuccess: (invite) => copyCode(invite.code) }
          )
        }
        type="button"
      >
        Generate invite code
      </button>
      <p className="mt-2 text-xs" role="status">
        {feedback}
      </p>
      {(createInvite.error || revokeInvite.error || invitesQuery.error) && (
        <p
          className="text-(color:--workspace-warning-text) mt-2 text-xs"
          role="alert"
        >
          {
            (createInvite.error ?? revokeInvite.error ?? invitesQuery.error)
              ?.message
          }
        </p>
      )}
      <ul className="mt-2 grid gap-2">
        {invitesQuery.data?.map((invite) => (
          <li
            className="flex flex-wrap items-center gap-2 rounded-lg bg-(--workspace-tint) p-2 text-xs"
            key={invite.id}
          >
            <code className="mr-auto">{invite.code}</code>
            <time
              className="text-(color:--workspace-secondary)"
              dateTime={invite.expiresAt}
            >
              Expires {new Date(invite.expiresAt).toLocaleDateString()}
            </time>
            <button
              className="rounded px-1.5 py-1 hover:bg-(--workspace-card)"
              onClick={() => copyCode(invite.code)}
              type="button"
            >
              Copy
            </button>
            <button
              className="text-(color:--workspace-warning-text) rounded px-1.5 py-1 hover:bg-(--workspace-card)"
              disabled={revokeInvite.isPending}
              onClick={() => revokeInvite.mutate(invite.id)}
              type="button"
            >
              Revoke
            </button>
          </li>
        ))}
      </ul>
    </HomeDialog>
  );
}

export function HomePage() {
  const signOut = useOutletContext<() => Promise<void>>();
  const { user } = useAuthSession();
  const canManage = user?.role === "OWNER" || user?.role === "ADMIN";
  const organization = useOrg(user?.orgId);
  const clients = useClients();
  const home = useHome();
  const [dialog, setDialog] = useState<Dialog>();
  const activeClients =
    clients.data?.filter((client) => client.status === "ACTIVE") ?? [];

  useEffect(() => {
    function openSearch(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setDialog("search");
      }
    }
    window.addEventListener("keydown", openSearch);
    return () => window.removeEventListener("keydown", openSearch);
  }, []);

  const data = home.data;
  const { state } = useLocation();
  const saved = readAppearance();
  const appearance = saved?.appearance ?? defaultAppearance;
  const [paper, highlight, accent, pigment, ink] = palettes[appearance.palette];
  const frame = saved ? saved.frame : "/images/eucalyptus-dashboard.webp";
  const themeStyle = {
    "--workspace-paper": `#${paper}`,
    "--workspace-pigment": `#${pigment}`,
    "--workspace-accent": `#${accent}`,
    "--workspace-highlight": `#${highlight}`,
    "--workspace-ink-pigment": `#${ink}`,
    "--workspace-frame": frame ? `url("${frame}")` : undefined,
    "--workspace-prominence": saved?.frame ? 1 : appearance.gradient / 100,
  } as CSSProperties;
  return (
    <div
      className="workspace-shell grid min-h-dvh grid-cols-[124px_minmax(0,1fr)] font-['DM_Sans'] min-[760px]:grid-cols-[162px_minmax(0,1fr)]"
      data-appearance-handoff={state?.appearanceHandoff || undefined}
      data-workspace-mode={appearance.mode}
      style={themeStyle}
    >
      <WorkspaceSidebar
        canManage={canManage}
        clients={activeClients}
        name={user?.name || "Account"}
        onInvite={() => setDialog("invite")}
        onSignOut={signOut}
        orgName={organization.data?.name ?? "Workspace"}
      />
      <main className="workspace-content @container relative isolate flex min-w-0 flex-col rounded-l-[22px] px-3 pt-12 pb-5 min-[760px]:px-6">
        <div
          aria-hidden="true"
          className="workspace-gradient pointer-events-none absolute inset-x-0 top-0 -z-10 rounded-tl-[22px]"
        />
        <DashboardHeader
          name={user?.name.trim().split(nameSeparator)[0]}
          onSearch={() => setDialog("search")}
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
          <>
            <Overview data={data} />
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
          </>
        )}
        <div className="flex-1" />
        <MeetingPill canManage={canManage} />
      </main>
      {dialog === "search" && (
        <WorkspaceSearch
          clients={activeClients}
          data={data}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog === "invite" && canManage && (
        <InviteDialog onClose={() => setDialog(undefined)} user={user} />
      )}
      {(dialog === "upcoming" || dialog === "overdue") && (
        <TaskQueueDialog kind={dialog} onClose={() => setDialog(undefined)} />
      )}
    </div>
  );
}
