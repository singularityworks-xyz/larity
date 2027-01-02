import { type ReactNode, useState } from "react";
import { useOutletContext } from "react-router-dom";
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

export function ClientWorkspace({ children }: { children: ReactNode }) {
  const { user } = useAuthSession();
  const canManage = user?.role === "OWNER" || user?.role === "ADMIN";
  const signOut = useOutletContext<() => Promise<void>>();
  const org = useOrg(user?.orgId);
  const clients = useClients();
  const { sidebarCollapsed, toggleSidebar } = useWorkspaceSidebar();
  const [inviting, setInviting] = useState(false);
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
      <main className="settings-panel workspace-scroll">
        <div className="settings-content @container">{children}</div>
      </main>
      {inviting && (
        <HomeDialog onClose={() => setInviting(false)} title="Invite team">
          <TeamInvites user={user} />
        </HomeDialog>
      )}
    </div>
  );
}
