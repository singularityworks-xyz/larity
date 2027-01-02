import { Suspense, useLayoutEffect, useRef, useState } from "react";
import { Outlet, useLocation, useOutletContext } from "react-router-dom";
import { defaultAppearance, readAppearance } from "../../auth/appearance";
import { useAuthSession } from "../../auth/use-session";
import { HomeDialog } from "../../home/home-dialog";
import { useWorkspaceSidebar } from "../../home/use-workspace-sidebar";
import { WorkspaceSidebar } from "../../home/workspace-sidebar";
import { workspaceThemeStyle } from "../../home/workspace-theme";
import { TeamInvites } from "../../org-invites/team-invites";
import { useOrg } from "../../orgs/use-org";
import { useClients } from "../use-clients";
import "../../home/workspace-appearance.css";

import "../clients.css";

export function ClientWorkspace() {
  const { user } = useAuthSession();
  const canManage = user?.role === "OWNER" || user?.role === "ADMIN";
  const signOut = useOutletContext<() => Promise<void>>();
  const org = useOrg(user?.orgId);
  const clients = useClients();
  const { sidebarCollapsed, toggleSidebar } = useWorkspaceSidebar();
  const [inviting, setInviting] = useState(false);
  const pane = useRef<HTMLElement>(null);
  const { pathname } = useLocation();

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on page changes and keep scroll when filtering.
  useLayoutEffect(() => {
    pane.current?.scrollTo(0, 0);
  }, [pathname]);
  return (
    <div
      className="workspace-shell workspace-viewport font-['DM_Sans']"
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      style={workspaceThemeStyle(
        readAppearance()?.appearance ?? defaultAppearance
      )}
    >
      <WorkspaceSidebar
        canManage={canManage}
        clients={
          clients.data?.filter(({ status }) => status === "ACTIVE") ?? []
        }
        collapsed={sidebarCollapsed}
        name={user?.name ?? "Account"}
        onInvite={() => setInviting(true)}
        onSignOut={signOut}
        onToggle={toggleSidebar}
        orgImage={org.data?.image}
        orgName={org.data?.name ?? "Workspace"}
        profileImage={user?.image}
      />
      <main className="clients-panel workspace-scroll" ref={pane}>
        <div className="clients-content @container">
          <Suspense fallback={<p role="status">Loading…</p>} key={pathname}>
            <Outlet />
          </Suspense>
        </div>
      </main>
      {inviting && (
        <HomeDialog onClose={() => setInviting(false)} title="Invite team">
          <TeamInvites user={user} />
        </HomeDialog>
      )}
    </div>
  );
}
