import { useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Dropdown } from "../../components/dropdown";
import { buttonClass, inputClass, textareaClass } from "../../lib/ui";
import {
  type MeetingFormDraft,
  meetingFormDraftKey,
} from "../meetings/setup/meeting-draft";
import { uploadProfileImage } from "../settings/profile-settings";
import { ClientWorkspace } from "./components/client-workspace";
import type { Client, ClientMemberRole } from "./types";
import { type CreateClientInput, useCreateClient } from "./use-create-client";

type Contact = NonNullable<CreateClientInput["members"]>[number] & {
  key: string;
};

const websiteProtocol = /^https?:\/\//i;

const roles: Array<{ value: ClientMemberRole; label: string }> = [
  { value: "CONTACT", label: "Contact" },
  { value: "PRIMARY_CONTACT", label: "Primary contact" },
  { value: "STAKEHOLDER", label: "Stakeholder" },
  { value: "DECISION_MAKER", label: "Decision-maker" },
];

export function AddClientPage() {
  const navigate = useNavigate();
  const cache = useQueryClient();
  const location = useLocation();
  const { setupKey, suggestedName } = (location.state ?? {}) as {
    setupKey?: string;
    suggestedName?: string;
  };
  const createClient = useCreateClient();
  const [members, setMembers] = useState<Contact[]>([]);
  const [status, setStatus] = useState<Client["status"]>("ACTIVE");
  const [saving, setSaving] = useState(false);
  const [savedClient, setSavedClient] = useState<Client>();
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const [requestId] = useState(() => crypto.randomUUID());

  function finish(client: Client) {
    if (setupKey && cache.getQueryData(meetingFormDraftKey(setupKey))) {
      cache.setQueryData<MeetingFormDraft>(
        meetingFormDraftKey(setupKey),
        (draft) =>
          draft && { ...draft, clientId: client.id, participantIds: [] }
      );
      navigate(-1);
      return;
    }
    navigate(
      setupKey
        ? `/meetings/start?clientId=${client.id}`
        : `/clients/${client.id}`,
      { replace: true }
    );
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: form validation and navigation share the save boundary.
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) {
      return;
    }
    setError("");
    const fields = new FormData(event.currentTarget);
    const read = (key: string) => String(fields.get(key) ?? "").trim();
    const name = read("name");
    const website = read("website");
    if (!name || (website && !websiteProtocol.test(website))) {
      setError(
        name
          ? "Enter a website starting with https:// or http://."
          : "Enter a client name."
      );
      return;
    }
    const policyName = read("policyName");
    const criteria = read("policyCriteria");
    if (Boolean(policyName) !== Boolean(criteria)) {
      setError("Enter both a guardrail name and its criteria.");
      return;
    }
    submitting.current = true;
    setSaving(true);
    try {
      const client =
        savedClient ??
        (await createClient.mutateAsync({
          requestId,
          policies: policyName
            ? [
                {
                  name: policyName,
                  description: criteria,
                  ruleType: "CUSTOM",
                  severity: "WARNING",
                },
              ]
            : undefined,
          name,
          description: read("description") || undefined,
          industry: read("industry") || undefined,
          status: setupKey ? "ACTIVE" : status,
          metadata: {
            website: website || undefined,
            notes: read("notes") || undefined,
          },
          members: members.map(
            ({ name: contactName, role, email, title, phone, department }) => ({
              name: contactName.trim(),
              role,
              email: email?.trim() || undefined,
              title: title?.trim() || undefined,
              phone: phone?.trim() || undefined,
              department: department?.trim() || undefined,
            })
          ),
        }));
      setSavedClient(client);
      const logo = fields.get("logo");
      if (logo instanceof File && logo.size) {
        const { image } = await uploadProfileImage(
          `/clients/${client.id}/image`,
          logo
        );
        cache.setQueryData<Client>(["client", client.id], { ...client, image });
        cache.invalidateQueries({ queryKey: ["clients"] });
      }
      finish(client);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not create the client."
      );
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  function updateContact(key: string, fields: Partial<Contact>) {
    setMembers((previous) =>
      previous.map((item) => (item.key === key ? { ...item, ...fields } : item))
    );
  }

  const submitLabel = setupKey ? "Create & return to meeting" : "Create client";

  return (
    <ClientWorkspace>
      <header className="settings-header">
        <h1>Add client</h1>
      </header>
      <form
        className="mx-auto grid w-full max-w-[620px] gap-4"
        onSubmit={submit}
      >
        <section
          aria-label="Client details"
          className="grid gap-4 rounded-2xl border border-border bg-bg-elevated p-5"
        >
          <input
            aria-label="Client name"
            className="w-full rounded-lg bg-transparent px-2 py-2 font-semibold text-2xl"
            defaultValue={suggestedName}
            maxLength={255}
            name="name"
            placeholder="Client name"
            required
          />
          <label className="grid gap-2 border-border border-t border-dashed pt-4">
            Logo{" "}
            <input
              accept="image/jpeg,image/png,image/webp"
              className={inputClass}
              name="logo"
              type="file"
            />
          </label>
          <label className="grid gap-2 border-border border-t border-dashed pt-4">
            Industry
            <input
              className={inputClass}
              maxLength={100}
              name="industry"
              placeholder="Optional"
            />
          </label>
          <label className="grid gap-2">
            Website
            <input
              className={inputClass}
              name="website"
              placeholder="https://example.com"
              type="url"
            />
          </label>
          <label className="grid gap-2">
            Description
            <textarea
              className={textareaClass}
              maxLength={1000}
              name="description"
              placeholder="What are you working on together?"
              rows={3}
            />
          </label>
        </section>
        <section className="grid gap-3 rounded-2xl border border-border bg-bg-elevated p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold">Key people</h2>
            <button
              className={buttonClass({ variant: "secondary" })}
              disabled={members.length >= 50}
              onClick={() =>
                setMembers((previous) => [
                  ...previous,
                  { key: crypto.randomUUID(), name: "", role: "CONTACT" },
                ])
              }
              type="button"
            >
              <Plus size={15} /> Add person
            </button>
          </div>
          {members.map((person) => (
            <div
              className="grid gap-2 border-border border-t border-dashed pt-3"
              key={person.key}
            >
              <div className="flex items-center gap-2">
                <input
                  aria-label="Contact name"
                  className={inputClass}
                  maxLength={255}
                  onChange={(event) =>
                    updateContact(person.key, { name: event.target.value })
                  }
                  placeholder="Name"
                  required
                  value={person.name}
                />
                <button
                  aria-label="Remove contact"
                  className={buttonClass({ variant: "secondary" })}
                  onClick={() =>
                    setMembers((previous) =>
                      previous.filter(({ key }) => key !== person.key)
                    )
                  }
                  type="button"
                >
                  <X size={15} />
                </button>
              </div>
              <Dropdown
                aria-label="Contact role"
                onValueChange={(role) => updateContact(person.key, { role })}
                options={roles}
                value={person.role}
              />
              <div className="grid gap-2 sm:grid-cols-2">
                {(["email", "title", "department", "phone"] as const).map(
                  (field) => (
                    <input
                      aria-label={field}
                      className={inputClass}
                      key={field}
                      maxLength={
                        { email: 255, title: 100, department: 100, phone: 50 }[
                          field
                        ]
                      }
                      onChange={(event) =>
                        updateContact(person.key, {
                          [field]: event.target.value,
                        })
                      }
                      placeholder={field[0]?.toUpperCase() + field.slice(1)}
                      type={field === "email" ? "email" : "text"}
                      value={person[field] ?? ""}
                    />
                  )
                )}
              </div>
            </div>
          ))}
        </section>
        <details className="rounded-2xl border border-border bg-bg-elevated p-5">
          <summary className="cursor-pointer font-semibold">
            Additional preferences
          </summary>
          <div className="mt-4 grid gap-3">
            {!setupKey && (
              <Dropdown
                aria-label="Client status"
                onValueChange={setStatus}
                options={[
                  { value: "ACTIVE", label: "Active" },
                  { value: "INACTIVE", label: "Inactive" },
                  { value: "ARCHIVED", label: "Archived" },
                ]}
                value={status}
              />
            )}
            <textarea
              aria-label="Internal notes"
              className={textareaClass}
              name="notes"
              placeholder="Internal notes"
              rows={3}
            />
            <label className="grid gap-2 border-border border-t border-dashed pt-3">
              Client guardrail
              <input
                className={inputClass}
                maxLength={255}
                name="policyName"
                placeholder="Optional name"
              />
            </label>
            <textarea
              aria-label="Enforcement criteria"
              className={textareaClass}
              maxLength={2000}
              name="policyCriteria"
              placeholder="When should Larity flag this?"
              rows={2}
            />
          </div>
        </details>
        {savedClient && error && (
          <p className="text-fg-muted text-sm">
            The client was saved. Retry the logo or continue without it.
          </p>
        )}
        {error && (
          <p className="text-danger-fg" role="alert">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-3">
          <button
            className={buttonClass({ variant: "secondary" })}
            disabled={saving}
            onClick={() => {
              if (savedClient) {
                finish(savedClient);
              } else if (setupKey) {
                navigate(-1);
              } else {
                navigate("/clients");
              }
            }}
            type="button"
          >
            {savedClient ? "Continue without logo" : "Cancel"}
          </button>
          <button className={buttonClass()} disabled={saving} type="submit">
            {saving ? "Saving…" : submitLabel}
          </button>
        </div>
      </form>
    </ClientWorkspace>
  );
}
