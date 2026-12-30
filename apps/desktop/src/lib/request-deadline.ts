// Keep caller cancellation and request expiry independent on older WebViews.
export function requestDeadline(ms: number, caller?: AbortSignal | null) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (caller?.aborted) {
    abort();
  } else {
    caller?.addEventListener("abort", abort, { once: true });
  }
  const timer = setTimeout(abort, ms);
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      caller?.removeEventListener("abort", abort);
    },
  };
}
