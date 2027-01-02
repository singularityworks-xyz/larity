import { useQuery } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import {
  Bell,
  Building2,
  Info,
  Mic,
  Palette,
  Shield,
  ShieldCheck,
  UserRound,
  Users,
  Video,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";
import {
  type Appearance,
  defaultAppearance,
  readAppearance,
  saveAppearance,
} from "../auth/appearance";
import { useAuthSession } from "../auth/use-session";
import { useClients } from "../clients/use-clients";
import { useWorkspaceSidebar } from "../home/use-workspace-sidebar";
import { WorkspaceSidebar } from "../home/workspace-sidebar";
import { workspaceThemeStyle } from "../home/workspace-theme";
import { TeamSettings } from "../org-invites/team-settings";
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
    description: "Your profile and sign-in details.",
  },
  {
    id: "appearance",
    label: "Appearance",
    icon: Palette,
    description: "Choose how your dashboard looks.",
  },
  {
    id: "audio",
    label: "Audio & devices",
    icon: Mic,
    description: "Check your microphone before a meeting.",
  },
  {
    id: "meetings",
    label: "Meetings",
    icon: Video,
    description: "Set up your next meeting or find your recaps.",
  },
  {
    id: "notifications",
    label: "Notifications",
    icon: Bell,
    description: "Manage desktop notification access.",
  },
  {
    id: "privacy",
    label: "Privacy & data",
    icon: Shield,
    description: "Find capture controls and get help with your data.",
  },
] as const;

const workspaceOverview = {
  id: "workspace",
  label: "Workspace profile",
  icon: Building2,
  description: "Your workspace name and image.",
} as const;

const workspaceTabs = [
  workspaceOverview,
  {
    id: "team",
    label: "Team & invites",
    icon: Users,
    description: "Manage members and invitation codes.",
  },
  {
    id: "guardrails",
    label: "Guardrails",
    icon: ShieldCheck,
    description:
      "Manage rules that apply across your workspace. Client-specific rules live on each client’s page.",
  },
] as const;

const supportTab = {
  id: "about",
  label: "About & support",
  icon: Info,
  description: "Get help with Larity.",
} as const;
type SettingsTab =
  | (typeof personalTabs)[number]
  | (typeof workspaceTabs)[number]
  | typeof supportTab;
const appearanceTab = personalTabs[1];
const auditTab = workspaceTabs[2];
const memberWorkspaceTabs = [workspaceOverview, auditTab];

function workspaceGroup(canManage: boolean) {
  return canManage
    ? { label: "Workspace · Admin", tabs: workspaceTabs }
    : { label: "Workspace", tabs: memberWorkspaceTabs };
}

function SettingsNavigation({
  activeTab,
  groups,
  onSelect,
}: {
  onSelect: (tab: string) => void;
  activeTab: SettingsTab["id"];
  groups: { label: string; tabs: readonly SettingsTab[] }[];
}) {
  return (
    <nav aria-label="Settings sections" className="settings-navigation">
      <label className="settings-section-picker">
        <span className="sr-only">Settings section</span>
        <select
          onChange={(event) => onSelect(event.currentTarget.value)}
          value={activeTab}
        >
          {groups.map(({ label, tabs }) => (
            <optgroup key={label} label={label}>
              {tabs.map(({ id, label: tabLabel }) => (
                <option key={id} value={id}>
                  {tabLabel}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      {groups.map(({ label, tabs }) => (
        <div className="settings-nav-group" key={label}>
          <p>{label}</p>
          {tabs.map(({ id, label: tabLabel, icon: Icon }) => (
            <Link
              aria-current={activeTab === id ? "page" : undefined}
              className="settings-nav-item"
              key={id}
              preventScrollReset
              to={`/settings?tab=${id}`}
            >
              <Icon aria-hidden size={15} />
              <span>{tabLabel}</span>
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
  const clients = useClients();
  const canManage = user?.role === "OWNER" || user?.role === "ADMIN";
  const { sidebarCollapsed, toggleSidebar } = useWorkspaceSidebar();
  const [appearance, setAppearance] = useState(
    () => readAppearance()?.appearance ?? defaultAppearance
  );
  const [search, setSearch] = useSearchParams();
  const groups: { label: string; tabs: readonly SettingsTab[] }[] = [
    { label: "Personal", tabs: personalTabs },
    workspaceGroup(canManage),
    { label: "Larity", tabs: [supportTab] },
  ];
  const tab =
    groups
      .flatMap(({ tabs }) => tabs)
      .find(({ id }) => id === search.get("tab")) ?? appearanceTab;

  function updateAppearance(change: Partial<Appearance>) {
    const next = { ...appearance, ...change };
    saveAppearance(next);
    setAppearance(next);
  }

  return (
    <div
      className="workspace-shell workspace-viewport font-['DM_Sans']"
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      style={workspaceThemeStyle(appearance)}
    >
      <WorkspaceSidebar
        canManage={canManage}
        clients={
          clients.data?.filter((client) => client.status === "ACTIVE") ?? []
        }
        collapsed={sidebarCollapsed}
        name={user?.name || "Account"}
        onInvite={() => setSearch({ tab: "team" })}
        onSignOut={signOut}
        onToggle={toggleSidebar}
        orgImage={organization.data?.image}
        orgName={orgName}
        profileImage={user?.image}
      />
      <main className="workspace-content workspace-main @container rounded-l-[22px] px-3 pt-10 pb-5 min-[760px]:px-4">
        <h1 className="mb-4 font-['Space_Grotesk'] font-semibold text-[clamp(1.75rem,5cqw,2.3rem)] tracking-tight">
          Settings
        </h1>
        <div className="settings-layout">
          <SettingsNavigation
            activeTab={tab.id}
            groups={groups}
            onSelect={(id) => setSearch({ tab: id })}
          />
          <section
            aria-labelledby="settings-heading"
            className="settings-panel workspace-scroll"
            key={tab.id}
          >
            <header className="mb-4">
              <h2
                className="font-['Space_Grotesk'] font-semibold text-2xl tracking-tight"
                id="settings-heading"
              >
                {tab.label}
              </h2>
              <p className="settings-muted mt-0.5 text-sm">{tab.description}</p>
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
            {tab.id === "team" && user && <TeamSettings user={user} />}
            {tab.id === "workspace" && (
              <WorkspaceTab canManage={canManage} organization={organization} />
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
                <SettingsRow label="Meeting recaps">
                  <Link className={settingsAction} to="/home#home-recaps">
                    View recaps
                  </Link>
                </SettingsRow>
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
          </section>
        </div>
      </main>
    </div>
  );
}
