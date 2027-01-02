import { Popover } from "@base-ui/react/popover";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Plus, Search } from "lucide-react";
import { useState } from "react";
import { api } from "../../../lib/api";
import { inputClass } from "../../../lib/ui";
import type { Client } from "../types";
import { useClientPins } from "../use-client-pins";

export function ClientPicker({
  client,
  canCreate,
  disabled,
  onCreate,
  onSelect,
}: {
  client?: Client;
  canCreate: boolean;
  disabled: boolean;
  onCreate: (name: string) => void;
  onSelect: (client: Client) => void;
}) {
  const { pins } = useClientPins();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [resultsLimit, setResultsLimit] = useState(25);
  const results = useQuery({
    enabled: open,
    queryKey: ["clients", "lookup", search.trim(), resultsLimit],
    queryFn: ({ signal }) =>
      api.get<Client[]>(
        `/clients?${new URLSearchParams({ search: search.trim(), limit: String(resultsLimit) })}`,
        { signal }
      ),
  });
  return (
    <Popover.Root onOpenChange={setOpen} open={open}>
      <Popover.Trigger
        aria-label={client ? `Client, ${client.name}` : "Select a client"}
        className="larity-dropdown-trigger setup-client"
        disabled={disabled}
        id="meeting-client"
      >
        <span className="larity-dropdown-value">
          {client?.name ?? "Select a client"}
        </span>
        <ChevronDown size={14} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          align="start"
          className="larity-dropdown-positioner"
          sideOffset={5}
        >
          <Popover.Popup
            aria-label="Choose a client"
            className="larity-dropdown-popup grid w-[min(320px,calc(100vw-32px))] gap-1 p-2"
          >
            <label className="flex items-center gap-2 px-2">
              <Search size={15} />
              <input
                aria-label="Search clients"
                className={inputClass}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setResultsLimit(25);
                }}
                placeholder="Search clients…"
                value={search}
              />
            </label>
            <div className="max-h-56 overflow-auto">
              {results.isPending && (
                <p className="px-2 py-2 text-fg-muted" role="status">
                  Loading clients…
                </p>
              )}
              {results.isError && (
                <button
                  className="larity-dropdown-option w-full"
                  onClick={() => results.refetch()}
                  type="button"
                >
                  Could not load clients. Retry
                </button>
              )}
              {results.data?.length === 0 && (
                <p className="px-2 py-2 text-fg-muted">No matching clients</p>
              )}
              {results.data
                ?.slice()
                .sort(
                  (left, right) =>
                    Number(pins.data?.includes(right.id) ?? false) -
                    Number(pins.data?.includes(left.id) ?? false)
                )
                .map((row) => (
                  <button
                    className="larity-dropdown-option w-full justify-between"
                    key={row.id}
                    onClick={() => {
                      onSelect(row);
                      setOpen(false);
                    }}
                    type="button"
                  >
                    {row.name}
                    {client?.id === row.id && (
                      <Check aria-label="Selected" size={14} />
                    )}
                  </button>
                ))}
              {results.data?.length === resultsLimit && resultsLimit < 100 && (
                <button
                  className="larity-dropdown-option w-full"
                  onClick={() =>
                    setResultsLimit((limit) => Math.min(limit + 25, 100))
                  }
                  type="button"
                >
                  Show more
                </button>
              )}
            </div>
            {canCreate && (
              <div className="border-border border-t border-dashed pt-1">
                <button
                  className="larity-dropdown-option w-full"
                  onClick={() => onCreate(search.trim())}
                  type="button"
                >
                  <Plus size={15} />
                  {search.trim() && !results.data?.length
                    ? `Create “${search.trim()}”`
                    : "Create new client"}
                </button>
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
