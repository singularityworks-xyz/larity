import { useQuery } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  Bell,
  Building2,
  Info,
  Mic,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Shield,
  ShieldCheck,
  UserRound,
  Video,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";
import {
  type Appearance,
  defaultAppearance,
  readAppearance,
  saveAppearance,
} from "../auth/appearance";
import { useAuthSession } from "../auth/use-session";
import { MeetingHistory } from "../home/meeting-history";
import { useWorkspaceSidebar } from "../home/use-workspace-sidebar";
import { workspaceThemeStyle } from "../home/workspace-theme";
import { TeamInvites } from "../org-invites/team-invites";
import { TeamMembers } from "../org-invites/team-settings";
import { useOrg } from "../orgs/use-org";
import { AppearanceSettings } from "./appearance-settings";
import { AudioSettings } from "./audio-settings";
import { GuardrailSettings } from "./guardrail-settings";
import { AccountSettings, WorkspaceSettings } from "./profile-settings";
import { settingsAction } from "./settings-styles";
import "../home/workspace-appearance.css";
import "./settings.css";

const personalTabs = [
  {
    id: "account",
    label: "Account",
    icon: UserRound,
  },
  {
    id: "appearance",
    label: "Appearance",
    icon: Palette,
  },
  {
    id: "audio",
    label: "Audio & devices",
    icon: Mic,
  },
  {
    id: "meetings",
    label: "Meetings",
    icon: Video,
  },
  {
    id: "notifications",
    label: "Notifications",
    icon: Bell,
  },
  {
    id: "privacy",
    label: "Privacy & data",
    icon: Shield,
  },
] as const;

const workspaceTabs = [
  { id: "workspace", label: "Workspace", icon: Building2 },
  { id: "guardrails", label: "Guardrails", icon: ShieldCheck },
] as const;

const supportTab = {
  id: "about",
  label: "About & support",
  icon: Info,
} as const;
type SettingsTab =
  | (typeof personalTabs)[number]
  | (typeof workspaceTabs)[number]
  | typeof supportTab;
const appearanceTab = personalTabs[1];

function SettingsNavigation({
  activeTab,
  collapsed,
  groups,
  onToggle,
}: {
  activeTab: SettingsTab["id"];
  collapsed: boolean;
  groups: { label: string; tabs: readonly SettingsTab[] }[];
  onToggle: () => void;
}) {
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  return (
    <nav
      aria-label="Settings sections"
      className="settings-navigation"
      id="settings-navigation"
    >
      <div className="settings-rail-header">
        <Link className="settings-back" title="Back to Larity" to="/home">
          <ArrowLeft aria-hidden size={16} />
          <span className={collapsed ? "sr-only" : undefined}>
            Back to Larity
          </span>
        </Link>
        <button
          aria-controls="settings-navigation"
          aria-expanded={!collapsed}
          aria-label={toggleLabel}
          className="settings-rail-toggle"
          onClick={onToggle}
          title={toggleLabel}
          type="button"
        >
          <ToggleIcon aria-hidden size={16} />
        </button>
      </div>
      {groups.map(({ label, tabs }) => (
        <div className="settings-nav-group" key={label}>
          {label !== "Larity" && (
            <p className={collapsed ? "sr-only" : undefined} title={label}>
              {label}
            </p>
          )}
          {tabs.map(({ id, label: tabLabel, icon: Icon }) => (
            <Link
              aria-current={activeTab === id ? "page" : undefined}
              className="settings-nav-item"
              key={id}
              preventScrollReset
              title={tabLabel}
              to={`/settings?tab=${id}`}
            >
              <Icon aria-hidden size={15} />
              <span className={collapsed ? "sr-only" : undefined}>
                {tabLabel}
              </span>
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}

function SettingsRow({
  children,
  description,
  label,
}: {
  children?: ReactNode;
  description?: string;
  label: string;
}) {
  return (
    <div className="settings-row">
      <div className="min-w-0">
        <h3>{label}</h3>
        {description && <p className="break-words">{description}</p>}
      </div>
      {children}
    </div>
  );
}

function NotificationSettings() {
  const readPermission = () =>
    typeof Notification === "undefined"
      ? "unavailable"
      : Notification.permission;
  const [permission, setPermission] = useState(readPermission);
  const [error, setError] = useState(false);

  async function request() {
    setError(false);
    try {
      setPermission(await Notification.requestPermission());
    } catch {
      setError(true);
    }
  }

  const description = {
    granted: "Allowed on this device.",
    default: "Allow Larity to show desktop notifications.",
    denied:
      "Blocked. To allow notifications, change the permissions for Larity in your system or browser settings.",
    unavailable:
      "Notification permissions aren’t available in this environment.",
  }[permission];

  return (
    <>
      <SettingsRow
        description={description}
        label="Desktop notification permission"
      >
        {permission === "default" && (
          <button className={settingsAction} onClick={request} type="button">
            Allow notifications
          </button>
        )}
      </SettingsRow>
      {error && (
        <p className="text-sm text-warning-fg" role="alert">
          Could not request notification permission.
        </p>
      )}
    </>
  );
}

function AboutSettings() {
  const version = useQuery({
    enabled: isTauri(),
    queryFn: getVersion,
    queryKey: ["desktop-version"],
    staleTime: Number.POSITIVE_INFINITY,
  });
  return (
    <>
      <SettingsRow
        description={
          version.data ? `Version ${version.data}` : "Work, with memory."
        }
        label="Larity Desktop"
      />
      <SettingsRow
        description="Contact your workspace admin for help with invitations, access, or policies."
        label="Workspace help"
      />
    </>
  );
}

function WorkspaceTab({
  canManage,
  organization,
}: {
  canManage: boolean;
  organization: ReturnType<typeof useOrg>;
}) {
  if (organization.data) {
    return (
      <WorkspaceSettings canManage={canManage} workspace={organization.data} />
    );
  }
  if (organization.isError) {
    return (
      <button
        className={settingsAction}
        onClick={() => organization.refetch()}
        type="button"
      >
        Retry loading workspace
      </button>
    );
  }
  return (
    <p className="settings-muted text-sm" role="status">
      Loading workspace…
    </p>
  );
}

export function SettingsPage() {
  const signOut = useOutletContext<() => Promise<void>>();
  const { user, refetch } = useAuthSession();
  const organization = useOrg(user?.orgId);
  const orgName = organization.data?.name ?? "Workspace";
  const canManage = user?.role === "OWNER" || user?.role === "ADMIN";
  const [appearance, setAppearance] = useState(
    () => readAppearance()?.appearance ?? defaultAppearance
  );
  const [search] = useSearchParams();
  const { sidebarCollapsed, toggleSidebar } = useWorkspaceSidebar();
  const groups: { label: string; tabs: readonly SettingsTab[] }[] = [
    { label: "Personal", tabs: personalTabs },
    { label: orgName, tabs: workspaceTabs },
    { label: "Larity", tabs: [supportTab] },
  ];
  const requestedTab = search.get("tab");
  const legacyTeamLink = requestedTab === "team";
  const panelRef = useRef<HTMLElement>(null);
  const tab =
    groups
      .flatMap(({ tabs }) => tabs)
      .find(({ id }) => id === (legacyTeamLink ? "workspace" : requestedTab)) ??
    appearanceTab;

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (tab.id !== "workspace" || !panel) {
      return;
    }
    if (legacyTeamLink && user?.orgId && canManage) {
      panel
        .querySelector("#workspace-invites")
        ?.scrollIntoView({ block: "start" });
    } else {
      panel.scrollTop = 0;
    }
  }, [canManage, legacyTeamLink, tab.id, user?.orgId]);

  function updateAppearance(change: Partial<Appearance>) {
    const next = { ...appearance, ...change };
    saveAppearance(next);
    setAppearance(next);
  }

  return (
    <div
      className="workspace-shell workspace-viewport settings-shell font-['DM_Sans']"
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      style={workspaceThemeStyle(appearance)}
    >
      <SettingsNavigation
        activeTab={tab.id}
        collapsed={sidebarCollapsed}
        groups={groups}
        onToggle={toggleSidebar}
      />
      <main
        aria-labelledby="settings-heading"
        className="settings-panel workspace-scroll"
        key={tab.id}
        ref={panelRef}
      >
        <div className="settings-content @container">
          <header className="settings-header">
            <h1 id="settings-heading">{tab.label}</h1>
          </header>
          {tab.id === "appearance" && (
            <AppearanceSettings
              appearance={appearance}
              name={user?.name.trim().split(" ")[0]}
              onChange={updateAppearance}
            />
          )}
          {tab.id === "audio" && <AudioSettings />}
          {tab.id === "guardrails" && (
            <GuardrailSettings
              canManage={canManage}
              key={user?.orgId}
              orgId={user?.orgId}
            />
          )}
          {tab.id === "workspace" && (
            <>
              <section
                aria-labelledby="workspace-profile"
                className="workspace-settings-section"
              >
                <h2
                  className="workspace-settings-title mb-3"
                  id="workspace-profile"
                >
                  Profile
                </h2>
                <WorkspaceTab
                  canManage={canManage}
                  organization={organization}
                />
              </section>
              {canManage && user?.orgId && (
                <>
                  <TeamMembers orgId={user.orgId} user={user} />
                  <section
                    aria-labelledby="workspace-invites"
                    className="workspace-settings-section"
                  >
                    <h2
                      className="workspace-settings-title mb-3"
                      id="workspace-invites"
                    >
                      Invites
                    </h2>
                    <TeamInvites showHistory user={user} />
                  </section>
                </>
              )}
            </>
          )}
          {tab.id === "account" && user && (
            <AccountSettings
              orgName={orgName}
              refreshSession={refetch}
              signOut={signOut}
              user={user}
            />
          )}
          {tab.id === "notifications" && <NotificationSettings />}
          {tab.id === "meetings" && (
            <>
              <SettingsRow
                label={canManage ? "Create a meeting" : "Join a meeting"}
              >
                <Link
                  className={settingsAction}
                  to={canManage ? "/meetings/start" : "/meetings/join"}
                >
                  {canManage ? "Create meeting" : "Join meeting"}
                </Link>
              </SettingsRow>
              <MeetingHistory canManage={canManage} timezone={user?.timezone} />
            </>
          )}
          {tab.id === "privacy" && (
            <>
              <SettingsRow
                description="Use the device checks to see whether Larity can access your inputs."
                label="Microphone access"
              >
                <Link className={settingsAction} to="/settings?tab=audio">
                  Audio &amp; devices
                </Link>
              </SettingsRow>
              <SettingsRow
                description="Contact your workspace admin about access to or deletion of meeting records."
                label="Workspace data requests"
              />
            </>
          )}
          {tab.id === "about" && <AboutSettings />}
        </div>
      </main>
    </div>
  );
}
