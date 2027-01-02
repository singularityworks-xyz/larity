import { Plus, X } from "lucide-react";
import { useState } from "react";
import { Avatar } from "../../../../components/avatar";
import { Dropdown } from "../../../../components/dropdown";
import { buttonClass, cx, inputClass } from "../../../../lib/ui";
import { useClientMembers } from "../../../clients/use-client-members";
import { useCreateClientMember } from "../../../clients/use-create-client-member";

export function ExpectedParticipantsPicker({
  clientId,
  selectedIds,
  onSelectionChange,
}: {
  clientId: string;
  selectedIds: Set<string>;
  onSelectionChange: (ids: Set<string>) => void;
}) {
  const { data: members, isLoading } = useClientMembers(clientId);
  const createMember = useCreateClientMember();

  const [isAdding, setIsAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const toggleSelection = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    onSelectionChange(next);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) {
      return;
    }
    setError(null);
    try {
      const newMember = await createMember.mutateAsync({
        clientId,
        name: newName.trim(),
        role: "CONTACT",
      });
      const next = new Set(selectedIds);
      next.add(newMember.id);
      onSelectionChange(next);
      setIsAdding(false);
      setNewName("");
    } catch {
      setError("Failed to create participant. Please try again.");
    }
  };

  if (!clientId) {
    return null;
  }

  const available = members?.filter((m) => !selectedIds.has(m.id)) ?? [];
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {members
          ?.filter((m) => selectedIds.has(m.id))
          .map((m) => (
            <button
              aria-label={`Remove ${m.name}`}
              className="attendee"
              key={m.id}
              onClick={() => toggleSelection(m.id)}
              type="button"
            >
              <Avatar
                className="rounded-full"
                image={m.image}
                name={m.name}
                size={24}
              />
              {m.name}
              <X size={12} />
            </button>
          ))}
        {isLoading && <small>Loading contacts…</small>}
        {available.length > 0 && (
          <Dropdown
            aria-label="Add participant"
            className="add-contact"
            onValueChange={toggleSelection}
            options={available.map((m) => ({ value: m.id, label: m.name }))}
            placeholder="+ Add"
            value={null}
          />
        )}
        {!isAdding && (
          <button
            className="add-contact"
            onClick={() => setIsAdding(true)}
            type="button"
          >
            <Plus size={14} />
            New contact
          </button>
        )}
      </div>
      {isAdding && (
        <form
          className="mt-1 flex items-center gap-2 rounded-xl border border-border bg-bg-subtle p-2"
          onSubmit={handleCreate}
        >
          <input
            autoFocus
            className={cx(
              inputClass,
              "flex-1 border-transparent bg-bg shadow-none"
            )}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New member name..."
            value={newName}
          />
          <button
            className={buttonClass({ variant: "secondary", size: "sm" })}
            disabled={!newName.trim() || createMember.isPending}
            type="submit"
          >
            Save
          </button>
          <button
            className={buttonClass({ variant: "ghost", size: "sm" })}
            onClick={() => setIsAdding(false)}
            type="button"
          >
            Cancel
          </button>
        </form>
      )}
      {error && (
        <div className="mt-1.5 text-[11px] text-danger-fg">{error}</div>
      )}
    </div>
  );
}
