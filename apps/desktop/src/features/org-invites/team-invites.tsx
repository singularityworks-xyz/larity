import { useState } from "react";
import { useOrgInvites } from "./use-org-invites";

const dialogButton =
  "rounded-lg bg-(--workspace-strong) px-3 py-1.5 font-semibold text-(color:--workspace-on-strong) text-xs hover:brightness-110 disabled:opacity-60";

export function TeamInvites({ user }: { user: unknown }) {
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
    <div>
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
    </div>
  );
}
