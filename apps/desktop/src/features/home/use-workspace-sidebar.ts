import { useState } from "react";

const sidebarPreferenceKey = "larity.sidebarCollapsed";

export function useWorkspaceSidebar() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return localStorage.getItem(sidebarPreferenceKey) === "true";
    } catch {
      return false;
    }
  });

  function toggleSidebar() {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    try {
      localStorage.setItem(sidebarPreferenceKey, String(next));
    } catch {
      // The sidebar remains usable if storage is unavailable.
    }
  }

  return { sidebarCollapsed, toggleSidebar };
}
