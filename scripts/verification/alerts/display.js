function visibleInScrollArea(card, root) {
  const bounds = card.getBoundingClientRect();
  let top = Math.max(0, bounds.top);
  let bottom = Math.min(innerHeight, bounds.bottom);
  let left = Math.max(0, bounds.left);
  let right = Math.min(innerWidth, bounds.right);
  for (let parent = card.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    const rect = parent.getBoundingClientRect();
    if (style.overflowY !== "visible" || parent === root) {
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
    }
    if (style.overflowX !== "visible" || parent === root) {
      left = Math.max(left, rect.left);
      right = Math.min(right, rect.right);
    }
    if (parent === root) {
      break;
    }
  }
  return (
    bottom - top >= Math.min(bounds.height, 48) &&
    right - left >= Math.min(bounds.width, 80)
  );
}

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
                !(
                  rect.width &&
                  rect.height &&
                  visibleInScrollArea(card, root)
                ) ||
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
  root.addEventListener("scroll", inspect, true);
  window.addEventListener("resize", inspect);
  document.addEventListener("visibilitychange", inspect);
  inspect();
  return () => {
    observer.disconnect();
    root.removeEventListener("scroll", inspect, true);
    window.removeEventListener("resize", inspect);
    document.removeEventListener("visibilitychange", inspect);
    for (const frame of pending.values()) {
      cancelAnimationFrame(frame);
    }
    pending.clear();
  };
}
