import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";

export function HomeDialog({
  children,
  onClose,
  title,
}: {
  children: ReactNode;
  onClose: () => void;
  title: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    dialog?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      aria-labelledby={titleId}
      className="m-auto max-h-[min(80vh,42rem)] w-full max-w-[min(32rem,calc(100%-2rem))] overflow-y-auto rounded-2xl border border-[var(--workspace-line,#dce6db)] bg-[var(--workspace-card,white)] p-5 font-['DM_Sans'] text-[var(--workspace-ink,#1c251e)] shadow-xl backdrop:bg-[#223d2a]/35"
      onCancel={onClose}
      ref={ref}
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="font-['Space_Grotesk'] font-medium text-xl" id={titleId}>
          {title}
        </h2>
        <button
          aria-label="Close"
          className="rounded-lg p-2 hover:bg-[var(--workspace-tint,#edf3eb)]"
          onClick={onClose}
          type="button"
        >
          <X size={16} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
