import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, Ticket, Users } from "lucide-react";
import { useState } from "react";
import { Avatar } from "../../components/avatar";
import { api } from "../../lib/api";
import type { AuthUser } from "../auth/use-session";
import { settingsInput } from "../settings/profile-settings";
import { settingsAction } from "../settings/settings-styles";
import { TeamInvites } from "./team-invites";

interface Member {
  email: string;
  id: string;
  image?: string | null;
  name: string;
  role: "OWNER" | "ADMIN" | "MEMBER";
}

type MemberChange =
  | { member: Member; type: "remove" }
  | { member: Member; type: "role"; role: "ADMIN" | "MEMBER" };

const roles = { OWNER: "Owner", ADMIN: "Admin", MEMBER: "Member" };
const secondary = "settings-muted text-xs";

function TeamMembers({ user, orgId }: { user: AuthUser; orgId: string }) {
  const queryClient = useQueryClient();
  const queryKey = ["workspace-members", orgId];
  const path = `/workspace/${orgId}/members`;
  const members = useQuery({
    queryKey,
    queryFn: () => api.get<Member[]>(path),
  });
  const [search, setSearch] = useState("");
  const [confirmation, setConfirmation] = useState<MemberChange>();
  const [feedback, setFeedback] = useState("");
  const mutation = useMutation({
    mutationFn: (change: MemberChange) => {
      const memberPath = `${path}/${encodeURIComponent(change.member.id)}`;
      return change.type === "remove"
        ? api.delete(memberPath)
        : api.patch(memberPath, { role: change.role });
    },
    onMutate: () => setFeedback(""),
    onSuccess: async (_, change) => {
      queryClient.setQueryData<Member[]>(queryKey, (previous) =>
        previous?.flatMap((member) => {
          if (member.id !== change.member.id) {
            return [member];
          }
          return change.type === "remove"
            ? []
            : [{ ...member, role: change.role }];
        })
      );
      setConfirmation(undefined);
      setFeedback(
        change.type === "remove"
          ? `${change.member.name} was removed.`
          : `${change.member.name} is now a workspace ${roles[change.role].toLowerCase()}.`
      );
      await queryClient.invalidateQueries({ queryKey });
    },
  });
  const term = search.trim().toLowerCase();
  const visible = (members.data ?? []).filter(
    ({ name, email }) =>
      name.toLowerCase().includes(term) || email.toLowerCase().includes(term)
  );

  return (
    <>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-sm">
          Members{" "}
          {members.data && (
            <span className="settings-muted ml-1 font-medium tabular-nums">
              {members.data.length}
            </span>
          )}
        </h3>
        <label className="relative min-w-0">
          <Search
            aria-hidden
            className="settings-muted absolute top-2.5 left-2.5"
            size={15}
          />
          <input
            aria-label="Find a team member"
            className={`${settingsInput} pl-8`}
            onChange={(event) => setSearch(event.currentTarget.value)}
            placeholder="Find a member"
            type="search"
            value={search}
          />
        </label>
      </div>
      {members.isPending && (
        <p className={secondary} role="status">
          Loading members…
        </p>
      )}
      {members.isError && (
        <button
          className={settingsAction}
          onClick={() => members.refetch()}
          type="button"
        >
          Retry loading members
        </button>
      )}
      {members.isSuccess && !visible.length && (
        <p className={`${secondary} py-4`}>
          {term ? "No matching members." : "No members yet."}
        </p>
      )}
      {feedback && (
        <p className={secondary} role="status">
          {feedback}
        </p>
      )}
      <ul className="divide-y divide-(--workspace-line) border-(--workspace-line) border-t">
        {visible.map((member) => {
          const isSelf = member.id === user.id;
          const canEdit = !isSelf && member.role !== "OWNER";
          const canChangeRole = canEdit && user.role === "OWNER";
          const canRemove =
            canEdit && (canChangeRole || member.role === "MEMBER");
          return (
            <li className="py-3" key={member.id}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Avatar
                    className="size-8 shrink-0 bg-(--workspace-tint) text-[11px]"
                    image={member.image}
                    name={member.name}
                    size={32}
                  />
                  <div className="min-w-0">
                    <p className="break-words font-semibold text-sm">
                      {member.name}{" "}
                      {isSelf && <span className={secondary}>(you)</span>}
                    </p>
                    <p className={`${secondary} break-all`}>{member.email}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canChangeRole ? (
                    <select
                      aria-label={`Role for ${member.name}`}
                      className="rounded-lg border border-(--workspace-line) bg-white px-2 py-1.5 font-semibold text-xs"
                      disabled={mutation.isPending}
                      onChange={(event) => {
                        const role =
                          event.currentTarget.value === "ADMIN"
                            ? "ADMIN"
                            : "MEMBER";
                        mutation.reset();
                        setConfirmation({ member, type: "role", role });
                      }}
                      value={member.role}
                    >
                      <option value="ADMIN">Admin</option>
                      <option value="MEMBER">Member</option>
                    </select>
                  ) : (
                    <span className="rounded-md bg-(--workspace-tint) px-2 py-1 font-semibold text-xs">
                      {roles[member.role]}
                    </span>
                  )}
                  {canRemove && (
                    <button
                      aria-label={`Remove ${member.name}`}
                      className={settingsAction}
                      disabled={mutation.isPending}
                      onClick={() => {
                        mutation.reset();
                        setConfirmation({ member, type: "remove" });
                      }}
                      type="button"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
              {confirmation?.member.id === member.id && (
                <div className="mt-3 rounded-lg bg-(--workspace-row) p-3">
                  <p className="break-words font-semibold text-sm">
                    {confirmation.type === "remove"
                      ? `Remove ${member.name} from this workspace?`
                      : `Change ${member.name}’s role to ${roles[confirmation.role]}?`}
                  </p>
                  {confirmation.type === "remove" && (
                    <p className={secondary}>
                      Their workspace membership will end and their sessions
                      will be signed out.
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      className={settingsAction}
                      disabled={mutation.isPending}
                      onClick={() => setConfirmation(undefined)}
                      type="button"
                    >
                      Cancel
                    </button>
                    <button
                      className={
                        confirmation.type === "remove"
                          ? "rounded-lg bg-red-700 px-3 py-2 font-semibold text-white text-xs hover:bg-red-800 disabled:opacity-50"
                          : settingsAction
                      }
                      disabled={mutation.isPending}
                      onClick={() => mutation.mutate(confirmation)}
                      type="button"
                    >
                      {confirmation.type === "remove"
                        ? "Confirm removal"
                        : "Confirm role change"}
                    </button>
                  </div>
                  {mutation.error && (
                    <p className="mt-2 text-red-800 text-xs" role="alert">
                      {mutation.error.message}
                    </p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

const teamSections = [
  { key: "members", label: "Members", icon: Users },
  { key: "invites", label: "Invite codes", icon: Ticket },
] as const;

export function TeamSettings({ user }: { user: AuthUser }) {
  const [section, setSection] = useState<"members" | "invites">("invites");
  if (!user.orgId) {
    return null;
  }
  return (
    <>
      <fieldset
        aria-label="Team settings"
        className="mb-4 inline-flex max-w-full flex-wrap gap-1 rounded-lg border border-(--workspace-line) bg-(--workspace-row) p-1"
      >
        {teamSections.map(({ key, label, icon: Icon }) => (
          <button
            aria-pressed={key === section}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-semibold text-xs hover:bg-(--workspace-hover) aria-pressed:bg-(--workspace-tint)"
            key={key}
            onClick={() => setSection(key)}
            type="button"
          >
            <Icon aria-hidden size={14} />
            {label}
          </button>
        ))}
      </fieldset>
      {section === "members" ? (
        <TeamMembers orgId={user.orgId} user={user} />
      ) : (
        <TeamInvites showHistory user={user} />
      )}
    </>
  );
}
