import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Building2,
  ChevronDown,
  Plus,
  Upload,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { getInitials } from "../../components/avatar";
import { Dropdown } from "../../components/dropdown";
import { inputClass, textareaClass } from "../../lib/ui";
import {
  type MeetingFormDraft,
  meetingFormDraftKey,
} from "../meetings/setup/meeting-draft";
import { uploadProfileImage } from "../settings/profile-settings";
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
  const { setupKey, suggestedName, directory } = (location.state ?? {}) as {
    directory?: string;
    setupKey?: string;
    suggestedName?: string;
  };
  const createClient = useCreateClient();
  const [clientName, setClientName] = useState(suggestedName ?? "");
  const [logoName, setLogoName] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const logoInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (setupKey) {
      nameInput.current?.focus();
    }
  }, [setupKey]);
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

  function goBack() {
    if (savedClient) {
      finish(savedClient);
    } else if (setupKey) {
      navigate(-1);
    } else {
      navigate(directory ?? "/clients");
    }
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
    if (
      !savedClient &&
      (!name || (website && !websiteProtocol.test(website)))
    ) {
      setError(
        name
          ? "Enter a website starting with https:// or http://."
          : "Enter a client name."
      );
      return;
    }
    const policyName = read("policyName");
    const criteria = read("policyCriteria");
    if (!savedClient && Boolean(policyName) !== Boolean(criteria)) {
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
    <>
      <button
        className="client-detail-back"
        disabled={saving}
        onClick={goBack}
        type="button"
      >
        <ArrowLeft aria-hidden size={15} />{" "}
        {setupKey ? "Meeting setup" : "Clients"}
      </button>
      <header className="clients-heading">
        <h1>Add client</h1>
        {setupKey && (
          <p className="mt-1 text-(--workspace-secondary) text-sm">
            The new client will be selected when you return to your meeting
            draft.
          </p>
        )}
      </header>
      <form className="client-create-form" onSubmit={submit}>
        <section
          aria-label="Client details"
          className="client-detail-panel grid gap-3"
        >
          <div className="client-create-identity">
            <span aria-hidden className="clients-mark client-create-mark">
              {clientName.trim() ? (
                getInitials(clientName)
              ) : (
                <Building2 size={19} />
              )}
            </span>
            <label className="client-create-field min-w-0 flex-1">
              Client name
              <input
                className={inputClass}
                disabled={saving || Boolean(savedClient)}
                maxLength={255}
                name="name"
                onChange={(event) => setClientName(event.target.value)}
                placeholder="e.g. Northwind"
                ref={nameInput}
                required
                value={clientName}
              />
            </label>
            <div className="client-create-logo">
              <input
                accept="image/jpeg,image/png,image/webp"
                aria-label="Logo"
                className="hidden"
                disabled={saving}
                name="logo"
                onChange={(event) =>
                  setLogoName(event.target.files?.[0]?.name ?? "")
                }
                ref={logoInput}
                type="file"
              />
              <button
                className="client-detail-action"
                disabled={saving}
                onClick={() => logoInput.current?.click()}
                type="button"
              >
                <Upload aria-hidden size={14} />
                {logoName ? "Change logo" : "Add logo"}
              </button>
            </div>
          </div>
          {logoName && (
            <div className="flex items-center gap-2 text-fg-muted text-xs">
              <span className="truncate" title={logoName}>
                {logoName}
              </span>
              <button
                className="shrink-0 underline"
                disabled={saving}
                onClick={() => {
                  if (logoInput.current) {
                    logoInput.current.value = "";
                  }
                  setLogoName("");
                }}
                type="button"
              >
                Remove logo
              </button>
            </div>
          )}
          <details
            className="client-create-disclosure"
            open={setupKey ? undefined : true}
          >
            <summary>
              <ChevronDown aria-hidden size={14} /> Company details{" "}
              <span>Optional</span>
            </summary>
            <fieldset
              className="client-create-fields"
              disabled={saving || Boolean(savedClient)}
            >
              <label className="client-create-field">
                Industry
                <input
                  className={inputClass}
                  maxLength={100}
                  name="industry"
                  placeholder="Optional"
                />
              </label>
              <label className="client-create-field">
                Website
                <input
                  className={inputClass}
                  name="website"
                  placeholder="https://example.com"
                  type="url"
                />
              </label>
              <label className="client-create-field client-create-description">
                Description
                <textarea
                  className={textareaClass}
                  maxLength={1000}
                  name="description"
                  placeholder="What are you working on together?"
                  rows={3}
                />
              </label>
            </fieldset>
          </details>
        </section>
        <fieldset
          className="client-detail-panel client-create-people grid gap-3"
          disabled={saving || Boolean(savedClient)}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2>Key people</h2>
              {!members.length && (
                <p className="mt-0.5 text-fg-muted text-xs">
                  Contacts are optional.
                </p>
              )}
            </div>
            <button
              className="client-detail-action"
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
                  className="client-detail-action"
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
        </fieldset>
        <details className="client-detail-panel client-create-disclosure client-create-preferences">
          <summary>
            <ChevronDown aria-hidden size={14} /> Additional preferences{" "}
            <span>Optional</span>
          </summary>
          <fieldset
            className="mt-4 grid gap-3"
            disabled={saving || Boolean(savedClient)}
          >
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
          </fieldset>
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
        <div className="client-create-footer">
          <button
            className="client-detail-action"
            disabled={saving}
            onClick={goBack}
            type="button"
          >
            {savedClient ? "Continue without logo" : "Cancel"}
          </button>
          <button className="clients-add" disabled={saving} type="submit">
            {saving ? "Saving…" : submitLabel}
          </button>
        </div>
      </form>
    </>
  );
}
