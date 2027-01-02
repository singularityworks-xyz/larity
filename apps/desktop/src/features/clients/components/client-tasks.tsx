import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../../lib/api";
import { buttonClass } from "../../../lib/ui";

interface ClientTask {
  assignee?: { name: string } | null;
  dueAt?: string | null;
  id: string;
  meeting?: { id: string; title: string } | null;
  priority?: string;
  status: "OPEN" | "IN_PROGRESS" | "BLOCKED" | "DONE" | "CANCELLED";
  title: string;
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
  const limit = compact ? 5 : 25;
  const key = ["client-tasks", clientId] as const;
  const tasks = useQuery({
    queryKey: [...key, offset, limit, compact],
    queryFn: ({ signal }) =>
      api.get<ClientTask[]>(
        `/clients/${clientId}/tasks?offset=${offset}&limit=${limit + 1}${compact ? "&commitments=open" : ""}`,
        { signal }
      ),
  });
  const mutation = useMutation({
    mutationFn: ({ id, done }: { id: string; done: boolean }) =>
      api.patch(`/clients/${clientId}/tasks/${id}`, { done }),
    onSuccess: async () => {
      await Promise.all(
        [key, ["clients"], ["home"], ["meetings"]].map((queryKey) =>
          cache.invalidateQueries({ queryKey })
        )
      );
    },
  });
  return (
    <section className="rounded-2xl border border-border bg-bg-elevated p-5">
      <h2 className="mb-3 font-semibold">{compact ? "Open tasks" : "Tasks"}</h2>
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
              checked={task.status === "DONE"}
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
