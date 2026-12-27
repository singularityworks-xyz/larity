// Run in the same renderer and on the same performance clock as audio capture.
// A history entry or a socket receipt is not a visible warning.
export function observeDisplay(root, report) {
  const seen = new Set();
  const pending = new Map();
  const inspect = () => {
    for (const card of root.querySelectorAll("[data-live-alert-id]")) {
      const id = card.dataset.liveAlertId;
      if (!id || seen.has(id) || pending.has(id)) {
        continue;
      }
      pending.set(
        id,
        requestAnimationFrame(() => {
          pending.set(
            id,
            requestAnimationFrame(() => {
              pending.delete(id);
              if (
                !root.contains(card) ||
                card.dataset.liveAlertId !== id ||
                document.visibilityState !== "visible"
              ) {
                return;
              }
              const rect = card.getBoundingClientRect();
              if (
                !(rect.width && rect.height) ||
                rect.bottom <= 0 ||
                rect.right <= 0 ||
                rect.top >= innerHeight ||
                rect.left >= innerWidth ||
                !card.checkVisibility({
                  opacityProperty: true,
                  visibilityProperty: true,
                })
              ) {
                return;
              }
              seen.add(id);
              report({ id, renderedMs: performance.now() });
            })
          );
        })
      );
    }
  };
  const observer = new MutationObserver(inspect);
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-live-alert-id"],
  });
  document.addEventListener("visibilitychange", inspect);
  inspect();
  return () => {
    observer.disconnect();
    document.removeEventListener("visibilitychange", inspect);
    for (const frame of pending.values()) {
      cancelAnimationFrame(frame);
    }
    pending.clear();
  };
}
