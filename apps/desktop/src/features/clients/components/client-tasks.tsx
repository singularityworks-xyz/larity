import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link } from "react-router-dom";
import { Dropdown } from "../../../components/dropdown";
import { api, apiRequest } from "../../../lib/api";
import { buttonClass, inputClass } from "../../../lib/ui";
import { HomeDialog } from "../../home/home-dialog";

interface ClientTask {
  assignee?: { name: string } | null;
  dueAt?: string | null;
  id: string;
  meeting?: { id: string; title: string } | null;
  priority?: string;
  status: "OPEN" | "IN_PROGRESS" | "BLOCKED" | "DONE" | "CANCELLED";
  title: string;
}

const statuses = [
  { value: "OPEN", label: "Open" },
  { value: "IN_PROGRESS", label: "In progress" },
  { value: "BLOCKED", label: "Blocked" },
  { value: "DONE", label: "Completed" },
  { value: "CANCELLED", label: "Cancelled" },
];
const priorities = ["LOW", "MEDIUM", "HIGH", "CRITICAL"].map((value) => ({
  value,
  label: value[0] + value.slice(1).toLowerCase(),
}));

function EditTask({
  clientId,
  task,
  close,
  changed,
}: {
  clientId: string;
  task: ClientTask | null;
  close: () => void;
  changed: () => Promise<void>;
}) {
  const [status, setStatus] = useState<string>(task?.status ?? "OPEN");
  const [priority, setPriority] = useState(task?.priority ?? "MEDIUM");
  const path = `/clients/${clientId}/tasks`;
  const save = useMutation({
    mutationFn: (body: object) =>
      task
        ? apiRequest(`${path}/${task.id}`, {
            method: "PUT",
            body: JSON.stringify(body),
          })
        : api.post(path, body),
    onSuccess: async () => {
      await changed();
      close();
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const due = String(fields.get("due") ?? "");
    save.mutate({
      title: fields.get("title"),
      status,
      priority,
      dueAt: due ? new Date(`${due}T23:59:59`).toISOString() : null,
    });
  }
  return (
    <HomeDialog onClose={close} title={task ? "Edit task" : "Add task"}>
      <form className="grid gap-3" onSubmit={submit}>
        <label className="grid gap-1">
          Title
          <input
            className={inputClass}
            defaultValue={task?.title}
            maxLength={255}
            name="title"
            required
          />
        </label>
        <label className="grid gap-1">
          Due date
          <input
            className={inputClass}
            defaultValue={
              task?.dueAt
                ? new Intl.DateTimeFormat("sv-SE").format(new Date(task.dueAt))
                : undefined
            }
            name="due"
            type="date"
          />
        </label>
        <Dropdown
          aria-label="Task status"
          onValueChange={setStatus}
          options={statuses}
          value={status}
        />
        <Dropdown
          aria-label="Task priority"
          onValueChange={setPriority}
          options={priorities}
          value={priority}
        />
        {save.isError && <p role="alert">{save.error.message}</p>}
        <button
          className={buttonClass()}
          disabled={save.isPending}
          type="submit"
        >
          Save task
        </button>
      </form>
    </HomeDialog>
  );
}

export function ClientTasks({
  clientId,
  canManage,
  compact = false,
}: {
  clientId: string;
  canManage: boolean;
  compact?: boolean;
}) {
  const cache = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [filter, setFilter] = useState("ALL");
  const [editing, setEditing] = useState<ClientTask | null>();
  const filterParams = new URLSearchParams();
  if (compact) {
    filterParams.set("commitments", "open");
  } else if (filter === "OVERDUE") {
    filterParams.set("overdue", "yes");
  } else if (filter !== "ALL") {
    filterParams.set("taskStatus", filter);
  }
  const limit = compact ? 5 : 25;
  const key = ["client-tasks", clientId] as const;
  const tasks = useQuery({
    queryKey: [...key, offset, limit, filterParams.toString()],
    queryFn: ({ signal }) =>
      api.get<ClientTask[]>(
        `/clients/${clientId}/tasks?offset=${offset}&limit=${limit + 1}&${filterParams}`,
        { signal }
      ),
  });
  async function refresh() {
    await Promise.all(
      [key, ["clients"], ["home"], ["meetings"], ["client", clientId]].map(
        (queryKey) => cache.invalidateQueries({ queryKey })
      )
    );
  }

  const mutation = useMutation({
    mutationFn: ({ id, done }: { id: string; done: boolean }) =>
      api.patch(`/clients/${clientId}/tasks/${id}`, { done }),
    onSuccess: refresh,
  });
  return (
    <section className="rounded-2xl border border-border bg-bg-elevated p-5">
      <h2 className="mb-3 font-semibold">{compact ? "Open tasks" : "Tasks"}</h2>
      {!compact && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <Dropdown
            aria-label="Filter tasks"
            onValueChange={(value) => {
              setFilter(value);
              setOffset(0);
            }}
            options={[
              { value: "ALL", label: "All tasks" },
              { value: "OVERDUE", label: "Overdue" },
              ...statuses,
            ]}
            value={filter}
          />
          {canManage && (
            <button
              className={buttonClass({ variant: "secondary" })}
              onClick={() => setEditing(null)}
              type="button"
            >
              Add task
            </button>
          )}
        </div>
      )}
      {editing !== undefined && (
        <EditTask
          changed={refresh}
          clientId={clientId}
          close={() => setEditing(undefined)}
          task={editing}
        />
      )}
      {tasks.isPending && <p role="status">Loading tasks…</p>}
      {tasks.isError && (
        <button
          className={buttonClass({ variant: "secondary" })}
          onClick={() => tasks.refetch()}
          type="button"
        >
          Could not load tasks. Retry
        </button>
      )}
      {tasks.data?.length === 0 && (
        <p className="text-fg-muted text-sm">
          No {compact ? "open " : ""}tasks.
        </p>
      )}
      {tasks.data?.slice(0, limit).map((task) => {
        const overdue =
          task.status !== "DONE" &&
          task.status !== "CANCELLED" &&
          task.dueAt &&
          new Date(task.dueAt).getTime() < Date.now();
        return (
          <div
            className="flex items-start gap-3 border-border border-t border-dashed py-3"
            key={task.id}
          >
            <input
              aria-label={`Complete ${task.title}`}
              checked={
                mutation.isPending && mutation.variables?.id === task.id
                  ? mutation.variables.done
                  : task.status === "DONE"
              }
              className="mt-1"
              disabled={
                !canManage || mutation.isPending || task.status === "CANCELLED"
              }
              onChange={(event) =>
                mutation.mutate({ id: task.id, done: event.target.checked })
              }
              type="checkbox"
            />
            <div className="flex-1">
              <p className="font-medium">{task.title}</p>
              <p className="text-fg-muted text-xs">
                {[
                  task.assignee?.name,
                  task.priority?.toLowerCase(),
                  task.status.toLowerCase().split("_").join(" "),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {task.meeting && (
                <Link
                  className="text-fg-muted text-xs underline"
                  to={`/meeting-post/${task.meeting.id}`}
                >
                  {task.meeting.title}
                </Link>
              )}
            </div>
            {!compact && canManage && (
              <button
                aria-label={`Edit ${task.title}`}
                className="rounded-lg px-2 text-fg-muted text-xs hover:bg-bg-subtle"
                onClick={() => setEditing(task)}
                type="button"
              >
                Edit
              </button>
            )}
            {task.dueAt && (
              <span
                className={
                  overdue ? "text-danger-fg text-xs" : "text-fg-muted text-xs"
                }
              >
                {overdue ? "Overdue · " : ""}
                {new Date(task.dueAt).toLocaleDateString()}
              </span>
            )}
          </div>
        );
      })}
      {mutation.isError && (
        <p className="text-danger-fg" role="alert">
          Could not update the task.
        </p>
      )}
      {!compact && (offset > 0 || (tasks.data?.length ?? 0) > limit) && (
        <div className="flex justify-end gap-2">
          <button
            className={buttonClass({ variant: "secondary" })}
            disabled={!offset}
            onClick={() => setOffset(offset - limit)}
            type="button"
          >
            Previous
          </button>
          <button
            className={buttonClass({ variant: "secondary" })}
            disabled={(tasks.data?.length ?? 0) <= limit}
            onClick={() => setOffset(offset + limit)}
            type="button"
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
}
