import {
  Check,
  ChevronDown,
  Copy,
  History,
  Ticket,
  UserPlus,
} from "lucide-react";
import { useState } from "react";
import { Dropdown } from "../../components/dropdown";
import { settingsAction, settingsPrimary } from "../settings/settings-styles";
import {
  type OrgInvite,
  useInviteHistory,
  useOrgInvites,
} from "./use-org-invites";

const expiry = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const secondary = "text-(color:--workspace-secondary) text-xs leading-relaxed";

function InviteRow({
  invite,
  confirming,
  busy,
  onConfirm,
  onCopy,
  onRevoke,
}: {
  invite: OrgInvite;
  confirming: boolean;
  busy: boolean;
  onConfirm: (id?: string) => void;
  onCopy: () => void;
  onRevoke: () => void;
}) {
  const creator = invite.invitedByUser?.name.trim() || "Unknown creator";
  return (
    <li className="flex min-w-0 flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <code className="select-all break-all font-semibold text-[13px] tracking-wider">
            {invite.code}
          </code>
          <span className="rounded-md bg-(--workspace-tint) px-1.5 py-0.5 font-semibold text-[11px]">
            {invite.role === "ADMIN" ? "Admin" : "Member"}
          </span>
        </div>
        <p className={`${secondary} mt-1 break-words`}>
          Created by <strong className="font-semibold">{creator}</strong>
        </p>
        <p className={secondary}>
          Expires{" "}
          <time dateTime={invite.expiresAt}>
            {expiry.format(new Date(invite.expiresAt))}
          </time>
        </p>
      </div>
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="w-full font-medium text-xs">
            Revoke this code immediately?
          </p>
          <button
            className={settingsAction}
            disabled={busy}
            onClick={() => onConfirm()}
            type="button"
          >
            Cancel
          </button>
          <button
            className="rounded-lg bg-red-700 px-3 py-2 font-semibold text-white text-xs hover:bg-red-800 disabled:opacity-60"
            disabled={busy}
            onClick={onRevoke}
            type="button"
          >
            {busy ? "Revoking…" : "Confirm revoke"}
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-1">
          <button
            aria-label={`Copy code ${invite.code}`}
            className={`${settingsAction} gap-1.5`}
            onClick={onCopy}
            type="button"
          >
            <Copy aria-hidden size={13} />
            Copy
          </button>
          <button
            aria-label={`Revoke code ${invite.code}`}
            className="rounded-lg px-2 py-2 font-medium text-xs hover:bg-red-50 hover:text-red-800 disabled:opacity-50"
            disabled={busy}
            onClick={() => onConfirm(invite.id)}
            type="button"
          >
            Revoke
          </button>
        </div>
      )}
    </li>
  );
}

const historyDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function HistoryTime({ date }: { date: string }) {
  return <time dateTime={date}>{historyDate.format(new Date(date))}</time>;
}

function InviteHistoryRow({ invite }: { invite: OrgInvite }) {
  const inactiveStatus = invite.revokedAt ? "Revoked" : "Expired";
  const status = invite.usedAt ? "Used" : inactiveStatus;
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-2">
        <code className="break-all font-semibold text-[13px] tracking-wider">
          {invite.code}
        </code>
        <span className="rounded-md bg-(--workspace-tint) px-1.5 py-0.5 font-semibold text-[11px]">
          {status}
        </span>
      </div>
      <p className={`${secondary} mt-1 break-words`}>
        Created by{" "}
        <strong className="font-semibold">
          {invite.invitedByUser?.name.trim() || "Unknown creator"}
        </strong>
        {" · "}
        <HistoryTime date={invite.createdAt} />
      </p>
      <p className={`${secondary} break-words`}>
        {invite.usedAt ? (
          <>
            Used by{" "}
            <strong className="font-semibold">
              {invite.usedByUser?.name.trim() || "Unknown user"}
            </strong>
            {" · "}
            <HistoryTime date={invite.usedAt} />
          </>
        ) : (
          <>
            {status}
            {" · "}
            <HistoryTime date={invite.revokedAt ?? invite.expiresAt} />
          </>
        )}
      </p>
    </li>
  );
}

function InviteHistory({ user }: { user: unknown }) {
  const history = useInviteHistory(user);
  const invites = history.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <div className="mt-2" id="invite-history">
      {history.isPending && (
        <p className={secondary} role="status">
          Loading invite history…
        </p>
      )}
      {history.isError && (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className={secondary}>{history.error.message}</p>
          <button
            className={settingsAction}
            onClick={() =>
              history.isFetchNextPageError
                ? history.fetchNextPage()
                : history.refetch()
            }
            type="button"
          >
            Retry
          </button>
        </div>
      )}
      {history.isSuccess && invites.length === 0 && (
        <p className={secondary}>
          Used, expired, and revoked codes will appear here.
        </p>
      )}
      <ul className="divide-y divide-(--workspace-line)">
        {invites.map((invite) => (
          <InviteHistoryRow invite={invite} key={invite.id} />
        ))}
      </ul>
      {history.hasNextPage && !history.isFetchNextPageError && (
        <button
          className={settingsAction}
          disabled={history.isFetching}
          onClick={() => history.fetchNextPage()}
          type="button"
        >
          {history.isFetchingNextPage ? "Loading…" : "Load older invites"}
        </button>
      )}
    </div>
  );
}

export function TeamInvites({
  user,
  showHistory = false,
}: {
  user: unknown;
  showHistory?: boolean;
}) {
  const { createInvite, invitesQuery, revokeInvite } = useOrgInvites(user);
  const [feedback, setFeedback] = useState("");
  const [confirming, setConfirming] = useState<string>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [hours, setHours] = useState(168);
  const invites = invitesQuery.data ?? [];

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setFeedback(`Copied ${code}.`);
    } catch {
      setFeedback(`Select and copy this code manually: ${code}`);
    }
  }

  function generate() {
    setFeedback("");
    setConfirming(undefined);
    revokeInvite.reset();
    createInvite.mutate(
      { role: "MEMBER", ttlHours: hours },
      {
        onSuccess: (invite) => copyCode(invite.code),
      }
    );
  }

  function revoke(id: string) {
    setFeedback("");
    createInvite.reset();
    revokeInvite.mutate(id, {
      onSuccess: () => {
        setConfirming(undefined);
        setFeedback("Code revoked.");
      },
    });
  }

  const error = createInvite.error ?? revokeInvite.error ?? invitesQuery.error;
  return (
    <div className="min-w-0">
      <div className="rounded-xl border border-(--workspace-card-border) bg-(--workspace-row) p-4">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-(--workspace-tint)">
            <UserPlus aria-hidden size={17} />
          </span>
          <div>
            <h3 className="font-semibold text-sm">Invite a team member</h3>
            <p className={secondary}>
              Each code lets one person join as a member.
            </p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <label
            className="flex flex-wrap items-center gap-2 font-medium text-xs"
            htmlFor="invite-expiry"
          >
            Expires in
            <Dropdown
              className="rounded-lg border border-(--workspace-line) bg-white px-2 py-2 font-semibold"
              disabled={createInvite.isPending}
              id="invite-expiry"
              onValueChange={(selected) => setHours(selected)}
              options={[
                { value: 1, label: "1 hour" },
                { value: 24, label: "1 day" },
                { value: 168, label: "7 days" },
                { value: 720, label: "30 days" },
              ]}
              value={hours}
            />
          </label>
          <button
            className={`${settingsPrimary} gap-1.5`}
            disabled={createInvite.isPending || revokeInvite.isPending}
            onClick={generate}
            type="button"
          >
            <Copy aria-hidden size={13} />
            {createInvite.isPending ? "Creating…" : "Create & copy code"}
          </button>
        </div>
      </div>
      <div role="status">
        {feedback && (
          <p className="mt-2 flex select-text items-center gap-1.5 break-all text-xs">
            <Check aria-hidden className="shrink-0" size={14} />
            {feedback}
          </p>
        )}
      </div>
      {error && (
        <div
          className="text-(color:--workspace-warning-text) mt-3 flex flex-wrap gap-2 text-xs"
          role="alert"
        >
          {error.message}
          {invitesQuery.error && (
            <button
              className="underline"
              onClick={() => invitesQuery.refetch()}
              type="button"
            >
              Retry
            </button>
          )}
        </div>
      )}
      <h3 className="mt-5 flex items-center gap-2 border-(--workspace-line) border-b pb-2.5 font-semibold text-sm">
        Active codes
        {invitesQuery.data && (
          <span className="rounded-md bg-(--workspace-tint) px-1.5 py-0.5 text-[11px] tabular-nums">
            {invites.length}
          </span>
        )}
      </h3>
      {invitesQuery.isPending && (
        <p className={`${secondary} py-4`}>Loading codes…</p>
      )}
      {invitesQuery.isSuccess && !invites.length && (
        <div className="grid justify-items-center gap-2 py-7 text-center">
          <Ticket
            aria-hidden
            className="text-(color:--workspace-secondary)"
            size={22}
          />
          <p className="font-semibold text-sm">No active codes</p>
          <p className={secondary}>
            Codes appear here until used, expired, or revoked.
          </p>
        </div>
      )}
      <ul className="divide-y divide-(--workspace-line)">
        {invites.map((invite) => (
          <InviteRow
            busy={revokeInvite.isPending || createInvite.isPending}
            confirming={confirming === invite.id}
            invite={invite}
            key={invite.id}
            onConfirm={setConfirming}
            onCopy={() => copyCode(invite.code)}
            onRevoke={() => revoke(invite.id)}
          />
        ))}
      </ul>
      {showHistory && (
        <section className="mt-4 border-(--workspace-line) border-t pt-3">
          <h3>
            <button
              aria-controls={historyOpen ? "invite-history" : undefined}
              aria-expanded={historyOpen}
              className={`${settingsAction} w-full justify-start gap-2`}
              onClick={() => setHistoryOpen(!historyOpen)}
              type="button"
            >
              <History aria-hidden size={15} />
              Invite history
              <ChevronDown
                aria-hidden
                className={historyOpen ? "ml-auto rotate-180" : "ml-auto"}
                size={15}
              />
            </button>
          </h3>
          {historyOpen && <InviteHistory user={user} />}
        </section>
      )}
    </div>
  );
}
