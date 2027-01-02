import { isTauri } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

function subscribe(update: () => void) {
  document.addEventListener("visibilitychange", update);
  window.addEventListener("focus", update);
  window.addEventListener("blur", update);
  return () => {
    document.removeEventListener("visibilitychange", update);
    window.removeEventListener("focus", update);
    window.removeEventListener("blur", update);
  };
}

function visible() {
  // A minimized native WebView can still report a visible document.
  return !document.hidden && (!isTauri() || document.hasFocus());
}

export function useWindowVisible() {
  return useSyncExternalStore(subscribe, visible, () => true);
}
