import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type FormEvent, memo, useCallback, useState } from "react";
import { Avatar } from "../../../components/avatar";
import { Dropdown } from "../../../components/dropdown";
import {
  buttonClass,
  formErrorClass,
  inputClass,
  labelClass,
} from "../../../lib/ui";
import { useAuthSession } from "../../auth/use-session";
import { HomeDialog } from "../../home/home-dialog";
import { ImageSettings } from "../../settings/profile-settings";
import type { ClientMember, ClientMemberRole } from "../types";
import { useClientMembers } from "../use-client-members";
import { useCreateClientMember } from "../use-create-client-member";
import { useDeleteClientMember } from "../use-delete-client-member";
import { useUpdateClientMember } from "../use-update-client-member";

const contactRoles: { value: ClientMemberRole; label: string }[] = [
  { value: "PRIMARY_CONTACT", label: "Primary contact" },
  { value: "CONTACT", label: "Contact" },
  { value: "STAKEHOLDER", label: "Stakeholder" },
  { value: "DECISION_MAKER", label: "Decision-maker" },
];
export function ClientMembersRoster({ clientId }: { clientId: string }) {
  const { user } = useAuthSession();
  const canManage = user?.role === "OWNER" || user?.role === "ADMIN";

  const { data: members, isLoading } = useClientMembers(clientId);
  const createMember = useCreateClientMember();

  const [isAdding, setIsAdding] = useState(false);
  const [newMemberName, setNewMemberName] = useState("");
  const [newMemberEmail, setNewMemberEmail] = useState("");
  const [newMemberImage, setNewMemberImage] = useState("");
  const [error, setError] = useState<string | null>(null);

  const handleAdd = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      if (!newMemberName.trim()) {
        return;
      }
      setError(null);

      try {
        await createMember.mutateAsync({
          clientId,
          name: newMemberName.trim(),
          email: newMemberEmail.trim() || undefined,
          image: newMemberImage.trim() || undefined,
          role: "CONTACT",
        });

        setNewMemberName("");
        setNewMemberEmail("");
        setNewMemberImage("");
        setIsAdding(false);
      } catch (err) {
        console.error("Failed to add member:", err);
        const message =
          err instanceof Error ? err.message : "Failed to add member";
        setError(message);
      }
    },
    [clientId, createMember, newMemberEmail, newMemberImage, newMemberName]
  );

  const handleToggleAdd = useCallback(() => {
    setIsAdding((prev) => !prev);
  }, []);

  const handleCancelAdd = useCallback(() => {
    setIsAdding(false);
  }, []);

  if (isLoading) {
    return (
      <div className="flex animate-pulse gap-4">
        <div className="h-16 w-32 rounded bg-bg-subtle" />
        <div className="h-16 w-32 rounded bg-bg-subtle" />
      </div>
    );
  }

  return (
    <section className="mt-8 flex flex-col gap-4">
      <div className="flex items-center justify-between border-border-subtle border-b pb-2">
        <h2 className="m-0 font-medium text-[14px] text-fg">Team Roster</h2>
        {canManage && (
          <button
            className={buttonClass({ variant: "ghost", size: "sm" })}
            onClick={handleToggleAdd}
            type="button"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Member
          </button>
        )}
      </div>

      <AnimatePresence>
        {isAdding && (
          <motion.form
            animate={{ height: "auto", opacity: 1 }}
            className="overflow-hidden"
            exit={{ height: 0, opacity: 0 }}
            initial={{ height: 0, opacity: 0 }}
            onSubmit={handleAdd}
          >
            <div className="mb-4 grid grid-cols-1 gap-4 rounded-lg border border-border bg-bg-elevated p-4 md:grid-cols-2">
              <div className="grid gap-1.5">
                <label className={labelClass} htmlFor="add-member-name">
                  Name
                </label>
                <input
                  autoFocus
                  className={inputClass}
                  id="add-member-name"
                  onChange={(e) => setNewMemberName(e.target.value)}
                  required
                  value={newMemberName}
                />
              </div>
              <div className="grid gap-1.5">
                <label className={labelClass} htmlFor="add-member-email">
                  Email (optional)
                </label>
                <input
                  className={inputClass}
                  id="add-member-email"
                  onChange={(e) => setNewMemberEmail(e.target.value)}
                  type="email"
                  value={newMemberEmail}
                />
              </div>
              <div className="grid gap-1.5 md:col-span-2">
                <label className={labelClass} htmlFor="add-member-image">
                  Image URL (optional)
                </label>
                <input
                  className={inputClass}
                  id="add-member-image"
                  onChange={(e) => setNewMemberImage(e.target.value)}
                  placeholder="https://example.com/avatar.png"
                  type="url"
                  value={newMemberImage}
                />
              </div>
              {error ? (
                <div className="md:col-span-2">
                  <p className={formErrorClass}>{error}</p>
                </div>
              ) : null}
              <div className="mt-2 flex justify-end gap-2 md:col-span-2">
                <button
                  className={buttonClass({ variant: "ghost" })}
                  onClick={handleCancelAdd}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  className={buttonClass({ variant: "primary" })}
                  disabled={createMember.isPending || !newMemberName.trim()}
                  type="submit"
                >
                  {createMember.isPending ? "Adding..." : "Save Member"}
                </button>
              </div>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      {members?.length || isAdding ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
          <AnimatePresence>
            {members?.map((member, i) => (
              <EditableMemberCard
                canManage={canManage}
                clientId={clientId}
                index={i}
                key={member.id}
                member={member}
              />
            ))}
          </AnimatePresence>
        </div>
      ) : (
        <div className="rounded-[var(--radius-1)] border border-border border-dashed bg-transparent p-6 text-center text-[13px] text-fg-muted">
          No team members added yet.
        </div>
      )}
    </section>
  );
}

const EditableMemberCard = memo(function EditableMemberCard({
  member,
  index,
  clientId,
  canManage,
}: {
  member: ClientMember;
  index: number;
  clientId: string;
  canManage: boolean;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const cache = useQueryClient();
  const [profileOpen, setProfileOpen] = useState(false);
  const [role, setRole] = useState(member.role);
  const [editName, setEditName] = useState(member.name);
  const [editEmail, setEditEmail] = useState(member.email || "");

  const [error, setError] = useState<string | null>(null);

  const updateMember = useUpdateClientMember();
  const deleteMember = useDeleteClientMember();

  const handleSave = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      if (!editName.trim()) {
        return;
      }
      setError(null);
      const form = new FormData(e.currentTarget);
      const read = (key: string) => String(form.get(key) ?? "").trim();
      const list = (key: string) =>
        read(key)
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);

      try {
        await updateMember.mutateAsync({
          clientId,
          memberId: member.id,
          data: {
            name: editName.trim(),
            email: editEmail.trim() || null,
            role,
            title: read("title"),
            department: read("department"),
            phone: read("phone"),
            notes: read("notes"),
            persona: {
              ...member.persona,
              tone: read("tone"),
              communicationStyle: read("communicationStyle"),
              likes: list("likes"),
              dislikes: list("dislikes"),
              keyPriorities: list("keyPriorities"),
            },
          },
        });
        setIsEditing(false);
      } catch (err) {
        console.error("Failed to update member:", err);
        const message =
          err instanceof Error ? err.message : "Failed to update member";
        setError(message);
      }
    },
    [
      clientId,
      editEmail,
      editName,
      member.id,
      member.persona,
      role,
      updateMember,
    ]
  );

  const handleDelete = useCallback(async () => {
    // biome-ignore lint/suspicious/noAlert: MVP confirm
    if (!confirm(`Are you sure you want to remove ${member.name}?`)) {
      return;
    }
    setError(null);
    try {
      await deleteMember.mutateAsync({ clientId, memberId: member.id });
    } catch (err) {
      console.error("Failed to delete member:", err);
      const message =
        err instanceof Error ? err.message : "Failed to delete member";
      setError(message);
    }
  }, [clientId, deleteMember, member.id, member.name]);

  const handleCancelEdit = useCallback(() => {
    setIsEditing(false);
  }, []);

  const handleStartEdit = useCallback(() => {
    setIsEditing(true);
  }, []);

  if (isEditing) {
    return (
      <motion.form
        animate={{ opacity: 1, y: 0 }}
        className="flex flex-col gap-3 rounded-xl border border-accent bg-bg-elevated p-4 shadow-lg"
        initial={{ opacity: 0, y: 10 }}
        onSubmit={handleSave}
      >
        <div className="grid gap-1.5">
          <label
            className={labelClass}
            htmlFor={`edit-member-name-${member.id}`}
          >
            Name
          </label>
          <input
            autoFocus
            className={inputClass}
            id={`edit-member-name-${member.id}`}
            onChange={(e) => setEditName(e.target.value)}
            required
            value={editName}
          />
        </div>
        <div className="grid gap-1.5">
          <label
            className={labelClass}
            htmlFor={`edit-member-email-${member.id}`}
          >
            Email (optional)
          </label>
          <input
            className={inputClass}
            id={`edit-member-email-${member.id}`}
            onChange={(e) => setEditEmail(e.target.value)}
            type="email"
            value={editEmail}
          />
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {(
            [
              { key: "title", label: "Job title", limit: 100 },
              { key: "department", label: "Department", limit: 100 },
              { key: "phone", label: "Phone", limit: 50 },
            ] as const
          ).map(({ key, label, limit }) => (
            <label className="grid gap-1 text-sm" key={key}>
              {label}
              <input
                className={inputClass}
                defaultValue={member[key] ?? ""}
                maxLength={limit}
                name={key}
              />
            </label>
          ))}
          <Dropdown
            aria-label="Contact role"
            onValueChange={setRole}
            options={contactRoles}
            value={role}
          />
        </div>
        <details className="rounded-xl border border-border p-3">
          <summary className="cursor-pointer font-medium">
            Communication preferences
          </summary>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {(
              [
                { key: "tone", label: "Preferred tone" },
                { key: "communicationStyle", label: "Communication style" },
                { key: "keyPriorities", label: "Key priorities" },
                { key: "likes", label: "Likes" },
                { key: "dislikes", label: "Dislikes" },
              ] as const
            ).map(({ key, label }) => (
              <label className="grid gap-1 text-sm" key={key}>
                {label}
                <textarea
                  className={inputClass}
                  defaultValue={
                    Array.isArray(member.persona?.[key])
                      ? member.persona?.[key].join("\n")
                      : String(member.persona?.[key] ?? "")
                  }
                  maxLength={2000}
                  name={key}
                  rows={2}
                />
              </label>
            ))}
            <label className="grid gap-1 text-sm">
              Notes
              <textarea
                className={inputClass}
                defaultValue={member.notes ?? ""}
                maxLength={2000}
                name="notes"
                rows={2}
              />
            </label>
          </div>
        </details>
        <ImageSettings
          image={member.image}
          label="Contact photo"
          name={member.name}
          path={`/clients/members/${member.id}/image`}
          saved={async () => {
            await cache.invalidateQueries({
              queryKey: ["client-members", clientId],
            });
          }}
        />
        {error ? <p className={formErrorClass}>{error}</p> : null}
        <div className="mt-2 flex items-center justify-between">
          <button
            className="font-medium text-[11px] text-danger-fg transition-colors hover:text-danger-fg/80"
            onClick={handleDelete}
            type="button"
          >
            Delete
          </button>
          <div className="flex items-center gap-2">
            <button
              className={buttonClass({ variant: "ghost", size: "sm" })}
              onClick={handleCancelEdit}
              type="button"
            >
              Cancel
            </button>
            <button
              className={buttonClass({ variant: "primary", size: "sm" })}
              disabled={updateMember.isPending || !editName.trim()}
              type="submit"
            >
              Save
            </button>
          </div>
        </div>
      </motion.form>
    );
  }

  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      className="group relative flex cursor-default items-center gap-3 rounded-xl border border-border bg-bg-elevated p-3 transition-all hover:border-accent/50 hover:shadow-[0_0_15px_rgba(255,255,255,0.03)]"
      initial={{ opacity: 0, y: 10 }}
      transition={{ delay: index * 0.05 }}
    >
      <Avatar
        className="size-10 shrink-0 bg-bg-emphasis text-sm"
        image={member.image}
        name={member.name}
      />
      <div className="flex flex-col overflow-hidden">
        <span className="truncate font-semibold text-[13px] text-fg">
          {member.name}
        </span>
        <span className="truncate text-[11px] text-fg-muted">
          {[member.role.replace("_", " "), member.title, member.department]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <span className="truncate text-fg-muted text-xs">
          {member._count
            ? `${member._count.meetingParticipations} attended`
            : ""}
          {member.meetingParticipations?.[0]?.attendedAt &&
            ` · Last met ${new Date(member.meetingParticipations[0].attendedAt).toLocaleDateString()}`}
        </span>
      </div>

      {canManage && (
        <div className="ml-auto shrink-0">
          <button
            className="rounded bg-bg-subtle px-2 py-1 font-medium text-[10px] text-fg-muted hover:bg-bg-emphasis hover:text-fg"
            onClick={handleStartEdit}
            type="button"
          >
            Edit
          </button>
        </div>
      )}

      <button
        className="rounded-lg px-2 py-1 text-fg-muted text-xs hover:bg-bg-emphasis"
        onClick={() => setProfileOpen(true)}
        type="button"
      >
        View contact
      </button>
      {profileOpen && (
        <HomeDialog onClose={() => setProfileOpen(false)} title={member.name}>
          <dl className="grid gap-3 text-sm">
            {[
              ["Email", member.email],
              ["Phone", member.phone],
              ["Notes", member.notes],
              ["Preferred tone", member.persona?.tone],
              ["Communication style", member.persona?.communicationStyle],
              [
                "Key priorities",
                Array.isArray(member.persona?.keyPriorities)
                  ? member.persona.keyPriorities.join(", ")
                  : undefined,
              ],
              [
                "Likes",
                Array.isArray(member.persona?.likes)
                  ? member.persona.likes.join(", ")
                  : undefined,
              ],
              [
                "Dislikes",
                Array.isArray(member.persona?.dislikes)
                  ? member.persona.dislikes.join(", ")
                  : undefined,
              ],
            ]
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <div
                  className="border-border border-t border-dashed pt-2"
                  key={label}
                >
                  <dt className="text-fg-muted text-xs">{label}</dt>
                  <dd className="whitespace-pre-wrap">{value}</dd>
                </div>
              ))}
          </dl>
        </HomeDialog>
      )}
    </motion.div>
  );
});
