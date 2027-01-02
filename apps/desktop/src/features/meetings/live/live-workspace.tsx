import { Bell, PanelRight, ShieldAlert } from "lucide-react";
import { createContext, type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { defaultAppearance, readAppearance } from "../../auth/appearance";
import { workspaceThemeStyle } from "../../home/workspace-theme";
import "../../home/workspace-appearance.css";
import "./live-workspace.css";

const tabs = ["Agenda", "Notes", "Insights"] as const;
export type LivePanel = (typeof tabs)[number] | "People";
export const LiveActions = createContext<{
  openPanel: (panel: LivePanel) => void;
  toolbar: HTMLDivElement | null;
  footer: HTMLDivElement | null;
} | null>(null);

export function LiveWorkspace({
  onRestoreIsland,
  header,
  summary,
  alerts,
  identityPrompts,
  alertCount = 0,
  conversation,
  sidebar,
  audio,
  sessionActions,
}: {
  onRestoreIsland?: () => void;
  header: ReactNode;
  summary: ReactNode;
  identityPrompts?: ReactNode;
  alerts?: ReactNode;
  alertCount?: number;
  conversation: ReactNode;
  sidebar: (panel: LivePanel) => ReactNode;
  audio?: ReactNode;
  sessionActions?: ReactNode;
}) {
  const [panel, setPanel] = useState<LivePanel>("Agenda");
  const [collapsed, setCollapsed] = useState(false);

  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  function openPanel(next: LivePanel) {
    setPanel(next);
    setCollapsed(false);
  }
  return (
    <LiveActions.Provider value={{ openPanel, toolbar, footer }}>
      <main
        className="workspace-shell live-workspace"
        style={workspaceThemeStyle(
          readAppearance()?.appearance ?? defaultAppearance
        )}
      >
        <div className="live-window-label">
          {onRestoreIsland
            ? createPortal(
                <button
                  className="restore-island"
                  onClick={onRestoreIsland}
                  type="button"
                >
                  <Bell size={14} />
                  Enable Larity notifications
                </button>,
                document.body
              )
            : "Live meeting"}
        </div>
        {header}
        {sessionActions}
        <div className="live-workspace-grid" data-collapsed={collapsed}>
          <section aria-label="Conversation" className="live-conversation">
            <div className="live-section-heading">
              <h2>Conversation</h2>
              <div className="live-tools" ref={setToolbar} />
              <button
                aria-controls="live-context"
                aria-expanded={!collapsed}
                aria-label={
                  collapsed ? "Show meeting sidebar" : "Hide meeting sidebar"
                }
                className="live-control"
                onClick={() => setCollapsed(!collapsed)}
                type="button"
              >
                <PanelRight size={17} />
              </button>
            </div>
            {conversation}
            {collapsed && alerts}
          </section>
          <aside className="live-context" hidden={collapsed} id="live-context">
            <nav aria-label="Meeting context">
              {tabs.map((tab) => (
                <button
                  aria-pressed={panel === tab}
                  key={tab}
                  onClick={() => setPanel(tab)}
                  type="button"
                >
                  {tab}
                </button>
              ))}
            </nav>
            <div className="live-context-content">
              {panel === "Insights" && summary}
              {sidebar(panel)}
            </div>
            {!collapsed && alerts}
          </aside>
          {identityPrompts}
        </div>
        <footer className="live-workspace-footer">
          <div className="live-audio-label">
            {audio || "Listening to the meeting"}
          </div>
          <div className="ml-auto" ref={setFooter} />
          <button
            className="live-control"
            onClick={() => {
              setPanel("Insights");
              setCollapsed(false);
            }}
            type="button"
          >
            <ShieldAlert size={16} /> Guardrails{" "}
            {alertCount > 0 && <span className="live-count">{alertCount}</span>}
          </button>
        </footer>
      </main>
    </LiveActions.Provider>
  );
}
