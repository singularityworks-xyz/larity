export const speechDisplayReference =
  "last active 10 ms audio window at -40 dBFS to full warning reason after double animation frame";

function visibleInScrollArea(card, root, whole = false) {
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
  if (whole) {
    return (
      bounds.height > 0 &&
      bounds.width > 0 &&
      bottom - top >= bounds.height - 1 &&
      right - left >= bounds.width - 1
    );
  }
  return (
    bottom - top >= Math.min(bounds.height, 48) &&
    right - left >= Math.min(bounds.width, 80)
  );
}

function reasonVisible(card, root) {
  const reason = card.querySelector("[data-alert-reason]");
  return (
    !!reason?.textContent?.trim() &&
    reason.checkVisibility({
      opacityProperty: true,
      visibilityProperty: true,
    }) &&
    visibleInScrollArea(card, root) &&
    visibleInScrollArea(reason, root, true)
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
              if (!reasonVisible(card, root)) {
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
    characterData: true,
    attributeFilter: [
      "data-live-alert-id",
      "data-alert-reason",
      "hidden",
      "class",
      "style",
    ],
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
