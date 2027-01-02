import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Avatar } from "../../components/avatar";
import { Dropdown } from "../../components/dropdown";
import { api } from "../../lib/api";
import { buttonClass, inputClass } from "../../lib/ui";
import { useAuthSession } from "../auth/use-session";
import { ClientWorkspace } from "./components/client-workspace";
import type { Client } from "./types";
import { useUpdateClient } from "./use-update-client";

const pageSize = 25;
const statusOptions = [
  { value: "ALL", label: "All clients" },
  { value: "ACTIVE", label: "Active" },
  { value: "INACTIVE", label: "Inactive" },
  { value: "ARCHIVED", label: "Archived" },
];
const sortOptions = [
  { value: "updated", label: "Recently updated" },
  { value: "name", label: "Name A–Z" },
  { value: "created", label: "Newest added" },
];

function ClientRowActions({
  client,
  directory,
}: {
  client: Client;
  directory: string;
}) {
  const navigate = useNavigate();
  const update = useUpdateClient();
  const base = `/meetings/start?clientId=${encodeURIComponent(client.id)}`;
  const options = [
    ...(client.status === "ACTIVE"
      ? [
          { value: "start", label: "Start meeting" },
          { value: "schedule", label: "Schedule meeting" },
        ]
      : []),
    { value: "edit", label: "Edit client" },
    {
      value: "status",
      label: client.status === "ARCHIVED" ? "Restore client" : "Archive client",
    },
  ];
  function choose(action: string) {
    if (action === "status") {
      update.mutate({
        id: client.id,
        data: { status: client.status === "ARCHIVED" ? "ACTIVE" : "ARCHIVED" },
      });
    } else if (action === "edit") {
      navigate(`/clients/${client.id}`, { state: { directory, edit: true } });
    } else {
      navigate(action === "schedule" ? `${base}&mode=schedule` : base);
    }
  }
  return (
    <div className="grid gap-1">
      <Dropdown
        aria-label={`Actions for ${client.name}`}
        disabled={update.isPending}
        onValueChange={choose}
        options={options}
        placeholder="Actions"
        value={null}
      />
      {update.isError && (
        <p className="text-danger-fg text-xs" role="alert">
          Could not change status.
        </p>
      )}
    </div>
  );
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: directory loading, error, empty and pagination states.
export function ClientsPage() {
  const [params, setParams] = useSearchParams();
  const { user } = useAuthSession();
  const canManage = user?.role === "OWNER" || user?.role === "ADMIN";
  const search = params.get("search") ?? "";
  const [term, setTerm] = useState(search.trim());
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 180);
    return () => clearTimeout(timer);
  }, [search]);
  const status = params.get("status") ?? "ALL";
  const sort = params.get("sort") ?? "updated";
  const pinnedOnly = params.get("pinned") === "yes";
  const commitments = params.get("commitments") === "open";
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const request = new URLSearchParams({
    search: term,
    sort,
    limit: String(pageSize + 1),
    offset: String(offset),
  });
  if (status !== "ALL") {
    request.set("status", status);
  }
  if (commitments) {
    request.set("commitments", "open");
  }

  if (pinnedOnly) {
    request.set("pinned", "yes");
  }

  function update(key: string, value: string) {
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (key !== "offset") {
          next.delete("offset");
        }
        if (value) {
          next.set(key, value);
        } else {
          next.delete(key);
        }
        return next;
      },
      { replace: true }
    );
  }

  const directory = useQuery({
    queryKey: ["clients", "directory", request.toString()],
    queryFn: ({ signal }) =>
      api.get<Client[]>(`/clients?${request}`, { signal }),
    placeholderData: keepPreviousData,
  });
  const rows = directory.data?.slice(0, pageSize) ?? [];

  return (
    <ClientWorkspace>
      <header className="settings-header flex flex-wrap items-center justify-between gap-3">
        <h1>Clients</h1>
        {canManage && (
          <Link className={buttonClass()} to="/clients/add">
            <Plus size={16} /> Add client
          </Link>
        )}
      </header>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <label className="flex min-w-[170px] flex-1 items-center gap-2">
          <Search aria-hidden className="shrink-0 text-fg-muted" size={16} />
          <input
            aria-label="Search clients"
            className={inputClass}
            maxLength={255}
            onChange={(event) => update("search", event.target.value)}
            placeholder="Search clients or people"
            type="search"
            value={search}
          />
        </label>
        <Dropdown
          aria-label="Filter clients by status"
          onValueChange={(value) =>
            update("status", value === "ALL" ? "" : value)
          }
          options={statusOptions}
          value={status}
        />
        <Dropdown
          aria-label="Sort clients"
          onValueChange={(value) => update("sort", value)}
          options={sortOptions}
          value={sort}
        />
        <label className="flex cursor-pointer items-center gap-2 px-2 py-2 text-sm">
          <input
            checked={commitments}
            onChange={(event) =>
              update("commitments", event.target.checked ? "open" : "")
            }
            type="checkbox"
          />{" "}
          Open tasks
        </label>
        <label className="flex cursor-pointer items-center gap-2 px-2 py-2 text-sm">
          <input
            checked={pinnedOnly}
            onChange={(event) =>
              update("pinned", event.target.checked ? "yes" : "")
            }
            type="checkbox"
          />{" "}
          Pinned
        </label>
      </div>
      {directory.isPending && (
        <p className="p-5 text-fg-muted" role="status">
          Loading clients…
        </p>
      )}
      {directory.isError && (
        <button
          className={buttonClass({ variant: "secondary" })}
          onClick={() => directory.refetch()}
          type="button"
        >
          Could not load clients. Retry
        </button>
      )}
      {directory.isSuccess && rows.length === 0 && (
        <p className="rounded-2xl border border-border bg-bg-elevated p-6 text-fg-muted">
          {search || status !== "ALL" || commitments || pinnedOnly
            ? "No clients match the current filters."
            : "No clients yet."}
        </p>
      )}
      {rows.length > 0 && (
        <section
          aria-label="Client directory"
          className="overflow-hidden rounded-2xl border border-border bg-bg-elevated px-4"
        >
          <div
            aria-hidden
            className="@min-[620px]:grid hidden grid-cols-[minmax(0,2fr)_1fr_1fr_1fr_auto] gap-4 py-3 text-fg-muted text-xs"
          >
            <span>Client</span>
            <span>People</span>
            <span>Last meeting</span>
            <span>Open tasks</span>
            <span>Status</span>
          </div>
          {rows.map((client) => (
            <div
              className="group grid @min-[620px]:grid-cols-[minmax(0,2fr)_1fr_1fr_1fr_auto] grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-border border-t border-dashed py-3"
              key={client.id}
            >
              <Link
                className="flex min-w-0 items-center gap-3 rounded-lg outline-offset-4 hover:text-accent"
                state={{ directory: `/clients?${params}` }}
                to={`/clients/${client.id}`}
              >
                <Avatar
                  className="size-9 shrink-0 rounded-[10px] bg-bg-emphasis text-xs"
                  image={client.image}
                  name={client.name}
                  size={36}
                />
                <span className="min-w-0">
                  <strong className="block truncate font-semibold">
                    {client.name}
                  </strong>
                  <small className="block truncate text-fg-muted">
                    {client.industry || "—"}
                  </small>
                </span>
              </Link>
              <span className="@min-[620px]:flex hidden items-center -space-x-1">
                {client.members?.map((member) => (
                  <Avatar
                    className="size-6 border-bg-elevated text-[9px]"
                    image={member.image}
                    key={member.id}
                    name={member.name}
                    size={24}
                  />
                ))}
                {!client.members?.length && (
                  <span className="text-fg-muted">—</span>
                )}
              </span>
              <span className="@min-[620px]:block hidden text-fg-muted text-xs">
                {client.meetings?.[0]?.endedAt
                  ? new Date(client.meetings[0].endedAt).toLocaleDateString()
                  : "—"}
              </span>
              <span className="@min-[620px]:block hidden text-fg-muted text-xs">
                {client._count?.tasks ?? 0}
              </span>
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-bg-subtle px-2 py-1 text-fg-muted text-xs capitalize">
                  {client.status.toLowerCase()}
                </span>
                {canManage && (
                  <ClientRowActions
                    client={client}
                    directory={`/clients?${params}`}
                  />
                )}
              </div>
            </div>
          ))}
        </section>
      )}
      {(offset > 0 || (directory.data?.length ?? 0) > pageSize) && (
        <nav
          aria-label="Client directory pages"
          className="mt-3 flex justify-end gap-2"
        >
          <button
            className={buttonClass({ variant: "secondary" })}
            disabled={!offset || directory.isFetching}
            onClick={() =>
              update("offset", String(Math.max(0, offset - pageSize)))
            }
            type="button"
          >
            Previous
          </button>
          <button
            className={buttonClass({ variant: "secondary" })}
            disabled={
              (directory.data?.length ?? 0) <= pageSize || directory.isFetching
            }
            onClick={() => update("offset", String(offset + pageSize))}
            type="button"
          >
            Next
          </button>
        </nav>
      )}
    </ClientWorkspace>
  );
}
