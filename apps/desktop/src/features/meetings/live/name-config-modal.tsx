import { useCallback, useEffect, useRef, useState } from "react";
import {
  buttonClass,
  cx,
  formGroupClass,
  heroTitleClass,
  inputClass,
  labelClass,
  panelClass,
} from "../../../lib/ui";

interface NameConfigModalProps {
  defaultName: string;
  onCancel: () => void;
  onConfirm: (name: string) => void;
  onSkip: () => void;
}

export function NameConfigModal({
  defaultName,
  onConfirm,
  onSkip,
  onCancel,
}: NameConfigModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const current = dialog.current;
    current?.showModal();
    return () => current?.close();
  }, []);
  const [name, setName] = useState(defaultName);

  const handleSubmit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const trimmed = name.trim();
      if (trimmed) {
        onConfirm(trimmed);
      }
    },
    [name, onConfirm]
  );

  return (
    <dialog
      aria-label="Configure display name"
      className={cx(
        panelClass,
        "m-auto w-full max-w-[420px] text-fg backdrop:bg-black/60"
      )}
      onCancel={onCancel}
      ref={dialog}
    >
      <h1 className={cx(heroTitleClass, "text-base")}>
        How should others see you?
      </h1>
      <p className="m-0 mt-1 mb-4 font-medium text-fg-muted text-xs leading-normal">
        This name appears in the participant list during the meeting.
      </p>
      <form className="grid gap-4" onSubmit={handleSubmit}>
        <div className={formGroupClass}>
          <label className={labelClass} htmlFor="display-name-input">
            Display name
          </label>
          <input
            autoFocus
            className={inputClass}
            id="display-name-input"
            onChange={(event) => setName(event.target.value)}
            placeholder="Your name"
            type="text"
            value={name}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            className={buttonClass({ variant: "ghost", size: "sm" })}
            onClick={onCancel}
            type="button"
          >
            Back
          </button>
          <button
            className={buttonClass({ variant: "ghost", size: "sm" })}
            onClick={onSkip}
            type="button"
          >
            Join with default name
          </button>
          <button
            className={buttonClass()}
            disabled={!name.trim()}
            type="submit"
          >
            Join meeting
          </button>
        </div>
      </form>
    </dialog>
  );
}
