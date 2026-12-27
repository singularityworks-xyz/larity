import { AlertGroup, type AlertGroupProps } from "../alerts/alert-group";

export function AlertRegion({
  alertsMuted,
  ...group
}: AlertGroupProps & { alertsMuted: boolean }) {
  return (
    <section
      aria-live="polite"
      className="z-[1] flex min-h-0 flex-1 flex-col px-3 py-2"
    >
      {alertsMuted ? (
        <span className="sr-only">Alerts muted</span>
      ) : (
        <AlertGroup {...group} />
      )}
    </section>
  );
}
