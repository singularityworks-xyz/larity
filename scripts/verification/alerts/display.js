const fullReasonReference =
  "last active 10 ms audio window at -40 dBFS to full warning reason after double animation frame";

export const speechDisplayReference = `${fullReasonReference} (measured CSS pixels)`;
export function displayBoundary(reference) {
  if (reference === speechDisplayReference) {
    return "measured_full_reason";
  }
  return reference === fullReasonReference ? "full_reason" : "unverified";
}

function measureBox(card, root) {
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
  return {
    width: bounds.width,
    height: bounds.height,
    visibleWidth: Math.min(bounds.width, Math.max(0, right - left)),
    visibleHeight: Math.min(bounds.height, Math.max(0, bottom - top)),
  };
}

function visibleAxis(size, visible) {
  return (
    Number.isFinite(size) &&
    Number.isFinite(visible) &&
    visible > 0 &&
    visible <= size &&
    size - visible <= 1
  );
}

// Share the same CSS-pixel test between the live observer and the signed
// observation reader. Only dimensions leave the viewer.
export function validReasonBox(box) {
  return (
    !!box &&
    typeof box === "object" &&
    Object.keys(box).length === 4 &&
    visibleAxis(box.width, box.visibleWidth) &&
    visibleAxis(box.height, box.visibleHeight)
  );
}

function visibleReasonBox(card, root) {
  const reason = card.querySelector("[data-alert-reason]");
  if (
    !(
      reason?.textContent?.trim() &&
      reason.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      })
    )
  ) {
    return;
  }
  const box = measureBox(card, root);
  if (
    box.visibleHeight < Math.min(box.height, 48) ||
    box.visibleWidth < Math.min(box.width, 80)
  ) {
    return;
  }
  const reasonBox = measureBox(reason, root);
  if (validReasonBox(reasonBox)) {
    return reasonBox;
  }
}

// Capture before dispatch so a snoozed or expired card earns no removal time.
export function observeRemoval(root, id, report) {
  const cards = () =>
    [...root.querySelectorAll("[data-live-alert-id]")].filter(
      (card) => card.dataset.liveAlertId === id
    );
  const before = cards();
  const visible = () =>
    root.isConnected && document.visibilityState === "visible";
  let status = "unverified";
  if (visible()) {
    if (!before.length) {
      status = "already_absent";
    } else if (before.length === 1 && visibleReasonBox(before[0], root)) {
      status = "removed";
    }
  }
  requestAnimationFrame(() => {
    if (!visible()) {
      status = "unverified";
    }
    requestAnimationFrame(() => {
      report(visible() && !cards().length ? status : "unverified");
    });
  });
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
              const reasonBox = visibleReasonBox(card, root);
              if (!reasonBox) {
                return;
              }
              seen.add(id);
              report({ id, renderedMs: performance.now(), reasonBox });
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
