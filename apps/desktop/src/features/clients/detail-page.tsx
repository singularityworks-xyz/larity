import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarDays, Video } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import {
  Link,
  useLocation,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { Avatar } from "../../components/avatar";
import { Dropdown } from "../../components/dropdown";
import { api } from "../../lib/api";
import { buttonClass, inputClass, textareaClass } from "../../lib/ui";
import { useAuthSession } from "../auth/use-session";
import { HomeDialog } from "../home/home-dialog";
import { MeetingHistory } from "../home/meeting-history";
import { useMeetings } from "../meetings/use-meetings";
import { ImageSettings } from "../settings/profile-settings";
import { ClientGuardrails } from "./components/client-guardrails";
import { ClientMembersRoster } from "./components/client-members-roster";
import { ClientTasks } from "./components/client-tasks";
import { ClientWorkspace } from "./components/client-workspace";
import type { Client } from "./types";
import { useClient } from "./use-client";
import { useClientMembers } from "./use-client-members";
import { useClientPins } from "./use-client-pins";
import { useUpdateClient } from "./use-update-client";

const tabs = ["Overview", "Meetings", "People", "Tasks", "Guardrails"];
const panel =
  "grid content-start gap-3 rounded-2xl border border-border bg-bg-elevated p-5";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={panel}>
      <h2 className="font-semibold">{title}</h2>
      {children}
    </section>
  );
}

interface ClientOverviewData {
  decisions: {
    id: string;
    title: string;
    createdAt?: string;
    content: string;
    meetingId?: string | null;
  }[];
  meetings: {
    id: string;
    title: string;
    createdAt?: string;
    endedAt: string | null;
    summary: unknown;
  }[];
  members?: { id: string; name: string; createdAt: string }[];
  openQuestions: { id: string; question: string; meetingId?: string | null }[];
  policyGuardrails: { id: string; name: string }[];
  tasks?: {
    id: string;
    title: string;
    completedAt: string | null;
    meetingId: string | null;
  }[];
}

function sourceLink(meetingId?: string | null) {
  return meetingId ? (
    <Link
      className="text-fg-muted text-xs underline"
      to={`/meeting-post/${meetingId}`}
    >
      View source meeting
    </Link>
  ) : null;
}

function meetingOutcome(summary: unknown) {
  if (
    summary &&
    typeof summary === "object" &&
    "outcome" in summary &&
    typeof summary.outcome === "string"
  ) {
    return summary.outcome;
  }
  return "";
}

function ClientActivity({ data }: { data: ClientOverviewData }) {
  const events = [
    ...data.meetings.map((row) => ({
      id: row.id,
      date: row.endedAt,
      text: row.title,
      kind: "Meeting completed",
      meetingId: row.id,
    })),
    ...data.decisions.map((row) => ({
      id: row.id,
      date: row.createdAt,
      text: row.title,
      kind: "Decision recorded",
      meetingId: row.meetingId,
    })),
    ...(data.members ?? []).map((row) => ({
      id: row.id,
      date: row.createdAt,
      text: row.name,
      kind: "Contact added",
      meetingId: null,
    })),
    ...(data.tasks ?? []).map((row) => ({
      id: row.id,
      date: row.completedAt,
      text: row.title,
      kind: "Task completed",
      meetingId: row.meetingId,
    })),
  ]
    .filter((row) => row.date)
    .sort(
      (left, right) =>
        Date.parse(right.date ?? "") - Date.parse(left.date ?? "")
    )
    .slice(0, 6);
  return (
    <Section title="Recent activity">
      {!events.length && (
        <p className="text-fg-muted text-sm">No activity yet.</p>
      )}
      {events.map((row) => (
        <div
          className="flex justify-between gap-2 border-border border-t border-dashed pt-3"
          key={row.id}
        >
          <div>
            <p className="text-fg-muted text-xs">{row.kind}</p>
            <p className="text-sm">{row.text}</p>
            {sourceLink(row.meetingId)}
          </div>
          <time
            className="shrink-0 text-fg-muted text-xs"
            dateTime={row.date ?? undefined}
          >
            {new Date(row.date ?? "").toLocaleDateString()}
          </time>
        </div>
      ))}
    </Section>
  );
}

function ClientOverview({
  client,
  canManage,
}: {
  client: Client;
  canManage: boolean;
}) {
  const facts = useQuery({
    queryKey: ["client", client.id, "overview"],
    queryFn: ({ signal }) =>
      api.get<ClientOverviewData>(`/clients/${client.id}/overview`, { signal }),
  });
  const memory =
    facts.data?.meetings
      .flatMap((meeting) => {
        const outcome = meetingOutcome(meeting.summary);
        return outcome ? [{ ...meeting, outcome }] : [];
      })
      .slice(0, 3) ?? [];
  const people = useClientMembers(client.id);
  const history = useMeetings({ clientId: client.id });

  const upcoming = (history.data ?? [])
    .filter(
      (row) =>
        row.status === "SCHEDULED" &&
        Date.parse(row.scheduledAt ?? "") > Date.now()
    )
    .sort(
      (left, right) =>
        Date.parse(left.scheduledAt ?? "") - Date.parse(right.scheduledAt ?? "")
    )[0];
  return (
    <div className="grid @min-[690px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] gap-4">
      <div className="grid content-start gap-4">
        <Section title="Client memory">
          {memory.length ? (
            memory.map((meeting) => (
              <div
                className="grid gap-1 border-border border-t border-dashed pt-3"
                key={meeting.id}
              >
                <p className="text-sm">{meeting.outcome}</p>
                <Link
                  className="text-fg-muted text-xs underline"
                  to={`/meeting-post/${meeting.id}`}
                >
                  {meeting.title}
                </Link>
              </div>
            ))
          ) : (
            <p className="text-fg-muted text-sm">
              Meeting outcomes will appear here after processing.
            </p>
          )}
        </Section>
        <Section title="Client context">
          <p className="whitespace-pre-wrap text-fg-muted text-sm leading-relaxed">
            {client.description || "No relationship notes yet."}
          </p>
          {client.metadata?.notes && (
            <p className="whitespace-pre-wrap border-border border-t border-dashed pt-3 text-sm">
              {client.metadata.notes}
            </p>
          )}
        </Section>
        {facts.isError && (
          <button
            className={buttonClass({ variant: "secondary" })}
            onClick={() => facts.refetch()}
            type="button"
          >
            Could not load client activity. Retry
          </button>
        )}
        {facts.data &&
          (facts.data.decisions.length > 0 ||
            facts.data.openQuestions.length > 0) && (
            <Section title="Decisions and open questions">
              {facts.data.decisions.map((decision) => (
                <div
                  className="grid gap-1 border-border border-t border-dashed pt-3"
                  key={decision.id}
                >
                  <strong className="font-medium text-sm">
                    {decision.title}
                  </strong>
                  <p className="text-fg-muted text-sm">{decision.content}</p>
                  {sourceLink(decision.meetingId)}
                </div>
              ))}
              {facts.data.openQuestions.map((question) => (
                <div
                  className="grid gap-1 border-border border-t border-dashed pt-3"
                  key={question.id}
                >
                  <p className="text-sm">{question.question}</p>
                  {sourceLink(question.meetingId)}
                </div>
              ))}
            </Section>
          )}
        <ClientTasks canManage={canManage} clientId={client.id} compact />
        {facts.data && <ClientActivity data={facts.data} />}
      </div>
      <div className="grid content-start gap-4">
        <Section title="Up next">
          {upcoming ? (
            <Link
              className="text-sm underline"
              to={`/meetings/${upcoming.id}/brief`}
            >
              {upcoming.title}
              <span className="block text-fg-muted text-xs">
                {new Date(upcoming.scheduledAt ?? "").toLocaleString()}
              </span>
            </Link>
          ) : (
            <p className="text-fg-muted text-sm">No upcoming meeting.</p>
          )}
        </Section>
        <Section title="Key people">
          {people.isPending && <p role="status">Loading contacts…</p>}
          {people.isError && (
            <button
              className={buttonClass({ variant: "secondary" })}
              onClick={() => people.refetch()}
              type="button"
            >
              Could not load contacts. Retry
            </button>
          )}
          {people.data?.length === 0 && (
            <p className="text-fg-muted text-sm">No contacts added.</p>
          )}
          {people.data?.slice(0, 4).map((person) => (
            <div
              className="flex items-center gap-2 border-border border-t border-dashed pt-3"
              key={person.id}
            >
              <Avatar
                className="size-8 text-xs"
                image={person.image}
                name={person.name}
                size={32}
              />
              <div>
                <p className="text-sm">{person.name}</p>
                <p className="text-fg-muted text-xs">
                  {person.role === "PRIMARY_CONTACT"
                    ? "Primary contact"
                    : (person.title ?? "Contact")}
                </p>
              </div>
            </div>
          ))}
        </Section>
        {!!facts.data?.policyGuardrails.length && (
          <Section title="Active client guardrails">
            {facts.data.policyGuardrails.map((rule) => (
              <p className="text-sm" key={rule.id}>
                {rule.name}
              </p>
            ))}
          </Section>
        )}
        <Section title="Client details">
          <p className="text-fg-muted text-sm">
            {client.industry ?? "No industry specified"}
          </p>
          {client.metadata?.website && (
            <p className="break-all text-sm">{client.metadata.website}</p>
          )}
        </Section>
      </div>
    </div>
  );
}

function EditClient({ client, close }: { client: Client; close: () => void }) {
  const update = useUpdateClient();
  const cache = useQueryClient();
  const [status, setStatus] = useState(client.status);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const read = (key: string) => String(fields.get(key) ?? "").trim();
    await update
      .mutateAsync({
        id: client.id,
        data: {
          name: read("name"),
          industry: read("industry"),
          description: read("description"),
          status,
          metadata: {
            ...client.metadata,
            website: read("website"),
            notes: read("notes"),
          },
        },
      })
      .then(close)
      .catch(() => undefined);
  }
  return (
    <HomeDialog onClose={close} title="Edit client">
      <ImageSettings
        image={client.image}
        label="Client logo"
        name={client.name}
        path={`/clients/${client.id}/image`}
        saved={async (image) => {
          cache.setQueryData<Client>(
            ["client", client.id],
            (previous) => previous && { ...previous, image }
          );
          await cache.invalidateQueries({ queryKey: ["clients"] });
        }}
      />
      <form className="grid gap-3" onSubmit={submit}>
        {(["name", "industry", "website"] as const).map((field) => (
          <label className="grid gap-1 text-sm capitalize" key={field}>
            {field}
            <input
              className={inputClass}
              defaultValue={
                (field === "website"
                  ? client.metadata?.website
                  : client[field]) ?? ""
              }
              maxLength={field === "industry" ? 100 : 255}
              name={field}
              required={field === "name"}
              type={field === "website" ? "url" : "text"}
            />
          </label>
        ))}
        <label className="grid gap-1 text-sm">
          Description
          <textarea
            className={textareaClass}
            defaultValue={client.description ?? ""}
            maxLength={1000}
            name="description"
          />
        </label>
        <label className="grid gap-1 text-sm">
          Internal notes
          <textarea
            className={textareaClass}
            defaultValue={client.metadata?.notes}
            name="notes"
          />
        </label>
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
        {update.isError && (
          <p className="text-danger-fg" role="alert">
            {update.error.message}
          </p>
        )}
        <button
          className={buttonClass()}
          disabled={update.isPending}
          type="submit"
        >
          Save changes
        </button>
      </form>
    </HomeDialog>
  );
}

export function ClientDetailPage() {
  const { clientId = "" } = useParams();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "Overview";
  const { user } = useAuthSession();
  const canManage = user?.role === "OWNER" || user?.role === "ADMIN";
  const query = useClient(clientId);
  const { pins, update: updatePin } = useClientPins();
  const pinned = pins.data?.includes(clientId) ?? false;
  const client = query.data;
  const [editing, setEditing] = useState(location.state?.edit === true);
  const start = `/meetings/start?clientId=${encodeURIComponent(clientId)}`;
  return (
    <ClientWorkspace>
      <Link
        className="mb-4 inline-flex items-center gap-2 text-fg-muted text-sm hover:text-fg"
        to={location.state?.directory ?? "/clients"}
      >
        <ArrowLeft size={15} /> Clients
      </Link>
      {query.isPending && <p role="status">Loading client…</p>}
      {query.isError && (
        <button
          className={buttonClass({ variant: "secondary" })}
          onClick={() => query.refetch()}
          type="button"
        >
          Could not load client. Retry
        </button>
      )}
      {client && (
        <>
          <header className="settings-header flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Avatar
                className="size-12 shrink-0 rounded-[12px] bg-bg-emphasis text-sm"
                image={client.image}
                name={client.name}
                size={48}
              />
              <div>
                <h1>{client.name}</h1>
                <p className="text-fg-muted text-sm">
                  {[client.industry, client.status.toLowerCase()]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            </div>
            <button
              aria-pressed={pinned}
              className={buttonClass({ variant: "secondary" })}
              disabled={!pins.isSuccess || updatePin.isPending}
              onClick={() =>
                updatePin.mutate({ id: clientId, pinned: !pinned })
              }
              type="button"
            >
              {pinned ? "Unpin client" : "Pin client"}
            </button>
            {canManage && (
              <div className="flex flex-wrap gap-2">
                <button
                  className={buttonClass({ variant: "secondary" })}
                  onClick={() => setEditing(true)}
                  type="button"
                >
                  Edit client
                </button>
                {client.status === "ACTIVE" && (
                  <>
                    <Link
                      className={buttonClass({ variant: "secondary" })}
                      to={`${start}&mode=schedule`}
                    >
                      <CalendarDays size={15} /> Schedule
                    </Link>
                    <Link className={buttonClass()} to={start}>
                      <Video size={15} /> Start meeting
                    </Link>
                  </>
                )}
              </div>
            )}
          </header>
          <nav
            aria-label="Client sections"
            className="mb-4 flex flex-wrap gap-1 border-border border-b border-dashed pb-3"
          >
            {tabs.map((label) => (
              <button
                aria-pressed={tab === label}
                className="rounded-lg px-3 py-2 text-sm hover:bg-bg-subtle aria-pressed:bg-bg-emphasis aria-pressed:font-semibold"
                key={label}
                onClick={() =>
                  setParams(label === "Overview" ? {} : { tab: label }, {
                    replace: true,
                    state: location.state,
                  })
                }
                type="button"
              >
                {label}
              </button>
            ))}
          </nav>
          {tab === "Meetings" && (
            <MeetingHistory
              canManage={canManage}
              clientId={client.id}
              timezone={user?.timezone}
            />
          )}
          {tab === "People" && <ClientMembersRoster clientId={client.id} />}
          {tab === "Tasks" && (
            <ClientTasks canManage={canManage} clientId={client.id} />
          )}
          {tab === "Guardrails" && <ClientGuardrails clientId={client.id} />}
          {(!tabs.includes(tab) || tab === "Overview") && (
            <ClientOverview canManage={canManage} client={client} />
          )}
          {updatePin.isError && (
            <p className="text-danger-fg" role="alert">
              Could not update the pin.
            </p>
          )}
          {canManage && editing && (
            <EditClient client={client} close={() => setEditing(false)} />
          )}
        </>
      )}
    </ClientWorkspace>
  );
}
