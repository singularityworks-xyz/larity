/** Process-local delivery for realtime input events. */
export type LocalEventListener = (
  channel: string,
  message: string
) => void | Promise<void>;

const listeners = new Set<LocalEventListener>();

export function subscribeLocalEvents(listener: LocalEventListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Deliver an event to all process-local listeners. */
export async function publishLocalEvent(
  channel: string,
  message: string
): Promise<void> {
  await Promise.all(
    [...listeners].map((listener) => listener(channel, message))
  );
}
