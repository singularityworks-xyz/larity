import { Select } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import { cx } from "../lib/ui";
import "./dropdown.css";

export interface DropdownOption<Value extends string | number = string> {
  disabled?: boolean;
  label: string;
  value: Value;
}

interface DropdownGroup<Value extends string | number> {
  label: string;
  options: readonly DropdownOption<Value>[];
}

type DropdownContent<Value extends string | number> =
  | { options: readonly DropdownOption<Value>[]; groups?: never }
  | { options?: never; groups: readonly DropdownGroup<Value>[] };

export function Dropdown<Value extends string | number>({
  "aria-label": ariaLabel,
  className,
  defaultOpen,
  disabled,
  groups,
  id,
  onDismiss,
  onOpen,
  onValueChange,
  options,
  placeholder,
  required,
  value,
}: DropdownContent<Value> & {
  "aria-label"?: string;
  className?: string;
  defaultOpen?: boolean;
  disabled?: boolean;
  id?: string;
  onOpen?: () => void;
  onDismiss?: () => void;
  onValueChange: (value: Value) => void;
  placeholder?: string;
  required?: boolean;
  value: Value | null;
}) {
  const items = options ?? groups.flatMap((group) => group.options);
  const renderOption = (option: DropdownOption<Value>) => (
    <Select.Item
      className="larity-dropdown-option"
      disabled={option.disabled}
      key={option.value}
      value={option.value}
    >
      <Select.ItemText>{option.label}</Select.ItemText>
      <Select.ItemIndicator className="larity-dropdown-check">
        <Check aria-hidden size={14} />
      </Select.ItemIndicator>
    </Select.Item>
  );

  return (
    <Select.Root<Value>
      defaultOpen={defaultOpen}
      disabled={disabled}
      items={items}
      modal={false}
      onOpenChange={(open, details) => {
        if (open) {
          onOpen?.();
        }
        if (!open && details.reason !== "item-press") {
          onDismiss?.();
        }
      }}
      onValueChange={(next) => {
        if (next !== null) {
          onValueChange(next);
        }
      }}
      required={required}
      value={value}
    >
      <Select.Trigger
        aria-label={ariaLabel}
        className={cx("larity-dropdown-trigger", className)}
        id={id}
      >
        <Select.Value
          className="larity-dropdown-value"
          placeholder={placeholder}
        />
        <Select.Icon className="larity-dropdown-chevron">
          <ChevronDown aria-hidden size={14} />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner
          align="start"
          alignItemWithTrigger={false}
          className="larity-dropdown-positioner"
          sideOffset={5}
        >
          <Select.Popup className="larity-dropdown-popup">
            <Select.List className="larity-dropdown-list">
              {groups
                ? groups.map((group) => (
                    <Select.Group key={group.label}>
                      <Select.GroupLabel className="larity-dropdown-group-label">
                        {group.label}
                      </Select.GroupLabel>
                      {group.options.map(renderOption)}
                    </Select.Group>
                  ))
                : items.map(renderOption)}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
