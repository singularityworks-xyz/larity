import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useState } from "react";

interface Item {
  done?: boolean;
  id: string;
  text: string;
}

export function LiveAgenda({
  initialItems,
  storageKey,
}: {
  initialItems: Item[];
  storageKey: string;
}) {
  const [items, setItems] = useState<Item[]>(() => {
    try {
      const value: unknown = JSON.parse(
        localStorage.getItem(storageKey) ?? "null"
      );
      if (
        Array.isArray(value) &&
        value.every(
          (item) =>
            typeof item?.id === "string" && typeof item.text === "string"
        )
      ) {
        return value;
      }
    } catch {
      // The waiting room agenda is still usable when local storage is unavailable.
    }
    return initialItems;
  });
  const [error, setError] = useState(false);
  const [newItem, setNewItem] = useState("");
  const complete = items.filter((item) => item.done).length;

  function update(next: Item[]) {
    setItems(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setError(false);
    } catch {
      setError(true);
    }
  }

  function move(index: number, direction: -1 | 1) {
    const next = [...items];
    const item = next[index];
    const other = next[index + direction];
    if (item && other) {
      next[index] = other;
      next[index + direction] = item;
      update(next);
    }
  }

  const current = items.findIndex((item) => !item.done);
  return (
    <section className="px-3 pb-4">
      <div className="flex items-baseline justify-between gap-2">
        <h3>Meeting agenda</h3>
        <span className="text-fg-muted text-xs tabular-nums">
          {complete} of {items.length}
        </span>
      </div>
      {items.length > 0 && (
        <div aria-hidden className="live-progress">
          {items.map((item) => (
            <span data-done={!!item.done} key={item.id} />
          ))}
        </div>
      )}
      <ul>
        {items.map((item, index) => (
          <li
            className="live-agenda-item"
            data-current={index === current}
            key={item.id}
          >
            <input
              aria-label={`Complete ${item.text}`}
              checked={Boolean(item.done)}
              onChange={(event) =>
                update(
                  items.map((row) =>
                    row.id === item.id
                      ? { ...row, done: event.target.checked }
                      : row
                  )
                )
              }
              type="checkbox"
            />
            <input
              aria-label={`Agenda item ${index + 1}`}
              className={item.done ? "text-fg-muted line-through" : ""}
              maxLength={180}
              onChange={(event) =>
                update(
                  items.map((row) =>
                    row.id === item.id
                      ? { ...row, text: event.target.value }
                      : row
                  )
                )
              }
              value={item.text}
            />
            <button
              aria-label={`Move item ${index + 1} up`}
              disabled={index === 0}
              onClick={() => move(index, -1)}
              type="button"
            >
              <ArrowUp size={13} />
            </button>
            <button
              aria-label={`Move item ${index + 1} down`}
              disabled={index === items.length - 1}
              onClick={() => move(index, 1)}
              type="button"
            >
              <ArrowDown size={13} />
            </button>
            <button
              aria-label={`Remove item ${index + 1}`}
              onClick={() => update(items.filter((row) => row.id !== item.id))}
              type="button"
            >
              <Trash2 size={13} />
            </button>
          </li>
        ))}
      </ul>
      <form
        className="live-add-row"
        onSubmit={(event) => {
          event.preventDefault();
          if (newItem.trim()) {
            update([
              ...items,
              { id: crypto.randomUUID(), text: newItem.trim() },
            ]);
            setNewItem("");
          }
        }}
      >
        <input
          aria-label="New agenda item"
          className="min-w-0 flex-1 rounded-md border border-border px-2 py-1"
          maxLength={180}
          onChange={(event) => setNewItem(event.target.value)}
          placeholder="Add agenda item"
          value={newItem}
        />
        <button
          aria-label="Add agenda item"
          className="live-control"
          disabled={!newItem.trim()}
          type="submit"
        >
          <Plus size={16} />
        </button>
      </form>
      {error && (
        <p className="mt-2 text-danger-fg text-xs" role="alert">
          Agenda changes couldn’t be saved on this device.
        </p>
      )}
    </section>
  );
}
