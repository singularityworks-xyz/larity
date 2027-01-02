import { Menu } from "@base-ui/react/menu";
import { ArrowDown, ArrowUp, Ellipsis, Pencil, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { AgendaItem } from "../types";
import "../../../components/dropdown.css";

export function AgendaRow({
  item,
  first,
  last,
  onEdit,
  onMove,
  onRemove,
}: {
  item: AgendaItem;
  first: boolean;
  last: boolean;
  onEdit: (text: string) => void;
  onMove: (offset: -1 | 1) => void;
  onRemove: () => void;
}) {
  const [edit, setEdit] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const editing = edit !== null;

  useLayoutEffect(() => {
    if (editing) {
      input.current?.focus();
      input.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus();
    }
  }, [editing]);

  function finishEdit() {
    restoreFocus.current = true;
    setEdit(null);
  }

  return (
    <li>
      {editing ? (
        <form
          className="waiting-agenda-edit"
          onSubmit={(event) => {
            event.preventDefault();
            const text = edit.trim();
            if (text) {
              onEdit(text);
              finishEdit();
            }
          }}
        >
          <input
            aria-label="Edit agenda item"
            onChange={(event) => setEdit(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                finishEdit();
              }
            }}
            ref={input}
            value={edit}
          />
          <button disabled={!edit.trim()} type="submit">
            Save
          </button>
          <button
            aria-label="Cancel editing"
            onClick={finishEdit}
            type="button"
          >
            <X size={15} />
          </button>
        </form>
      ) : (
        <div className="waiting-agenda-row">
          <span>{item.text}</span>
          <Menu.Root modal={false}>
            <Menu.Trigger aria-label={`Actions for ${item.text}`} ref={trigger}>
              <Ellipsis size={17} />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner
                align="end"
                className="larity-dropdown-positioner"
                sideOffset={4}
              >
                <Menu.Popup className="larity-dropdown-popup waiting-agenda-menu">
                  <Menu.Item
                    className="larity-dropdown-option"
                    onClick={() => setEdit(item.text)}
                  >
                    <Pencil size={14} /> Edit
                  </Menu.Item>
                  <Menu.Item
                    className="larity-dropdown-option"
                    disabled={first}
                    onClick={() => onMove(-1)}
                  >
                    <ArrowUp size={14} /> Move up
                  </Menu.Item>
                  <Menu.Item
                    className="larity-dropdown-option"
                    disabled={last}
                    onClick={() => onMove(1)}
                  >
                    <ArrowDown size={14} /> Move down
                  </Menu.Item>
                  <Menu.Item
                    className="larity-dropdown-option"
                    onClick={onRemove}
                  >
                    <X size={14} /> Remove
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        </div>
      )}
    </li>
  );
}
