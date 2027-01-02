import {
  CalendarDays,
  CircleCheck,
  LogOut,
  NotebookText,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Settings,
  Users,
} from "lucide-react";
import { Link, NavLink } from "react-router-dom";
import { Avatar, getInitials } from "../../components/avatar";
import { cx } from "../../lib/ui";
import type { Client } from "../clients/types";

export function WorkspaceSidebar({
  canManage,
  clients,
  collapsed,
  name,
  orgName,
  orgImage,
  profileImage,
  onInvite,
  onSignOut,
  onToggle,
}: {
  canManage: boolean;
  clients: Client[];
  collapsed: boolean;
  name: string;
  orgName: string;
  orgImage?: string | null;
  profileImage?: string | null;
  onInvite: () => void;
  onSignOut: () => Promise<void>;
  onToggle: () => void;
}) {
  const link = cx(
    "flex min-h-8 min-w-0 items-center gap-2 rounded-lg font-medium text-xs hover:bg-(--workspace-hover) aria-[current=page]:bg-(--workspace-strong) aria-[current=page]:text-(color:--workspace-on-strong) [&>svg]:size-3.5 [&>svg]:shrink-0",
    collapsed ? "justify-center" : "px-2"
  );
  const tooltip = (text: string) => (collapsed ? text : undefined);
  const label = collapsed ? "sr-only" : "truncate";
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";

  return (
    <aside
      aria-label="Workspace"
      className="text-(color:--workspace-ink) workspace-rail flex min-w-0 flex-col gap-0.5 px-2.5 pt-11 pb-3"
      id="workspace-sidebar"
    >
      <div
        className={cx(
          "mb-3 flex items-center justify-between",
          collapsed ? "flex-col gap-1.5" : "gap-1"
        )}
      >
        <Link
          aria-label="Larity home"
          className="flex min-w-0 items-center gap-1.5 font-['Space_Grotesk'] font-medium text-[17px] text-black tracking-tight min-[760px]:text-[21px]"
          title={tooltip("Larity home")}
          to="/home"
        >
          <svg
            aria-hidden="true"
            className="h-auto w-[18px] shrink-0"
            fill="currentColor"
            viewBox="0 0 36 33"
          >
            <path
              d="M13 7C13 8.10457 13.8954 9 15 9H25C26.1046 9 27 9.89543 27 11V15C27 16.1046 27.8954 17 29 17H34C35.1046 17 36 17.8954 36 19V30C36 31.6569 34.6569 33 33 33H3C1.34315 33 0 31.6569 0 30V3C0 1.34315 1.34315 0 3 0H11C12.1046 0 13 0.895431 13 2V7Z M5 5H8Q9 5 9 6V24H27V23Q27 22 28 22H30Q31 22 31 23V28Q31 29 30 29H5Q4 29 4 28V6Q4 5 5 5Z M13 13H16V17H13Z M20 13H23V17H20Z"
              fillRule="evenodd"
            />
          </svg>
          <span className={label}>Larity</span>
        </Link>
        <button
          aria-controls="workspace-sidebar"
          aria-expanded={!collapsed}
          aria-label={toggleLabel}
          className="grid size-7 shrink-0 place-items-center rounded-lg hover:bg-(--workspace-hover)"
          onClick={onToggle}
          title={toggleLabel}
          type="button"
        >
          <ToggleIcon aria-hidden size={15} />
        </button>
      </div>
      <div
        className={cx(
          "mb-3 flex min-w-0 items-center font-semibold text-xs",
          collapsed
            ? "justify-center"
            : "gap-2 rounded-lg border border-(--workspace-line) bg-(--workspace-row) p-1.5"
        )}
        data-workspace-mark=""
        title={orgName}
      >
        <Avatar
          className={cx(
            "shrink-0 rounded-md! border-0! text-[10px] shadow-none!",
            collapsed ? "size-7" : "size-5",
            !orgImage &&
              "text-(color:--workspace-on-strong)! bg-(--workspace-strong)!"
          )}
          image={orgImage}
          name={orgName}
          size={collapsed ? 28 : 20}
        />
        <span className={label}>{orgName}</span>
      </div>
      <p
        className={cx(
          "text-(color:--workspace-secondary) px-2 pb-1 font-semibold text-[10px] uppercase tracking-wide",
          collapsed && "sr-only"
        )}
      >
        Workspace
      </p>
      <nav aria-label="Home navigation" className="grid gap-0.5">
        <NavLink className={link} title={tooltip("Today")} to="/home">
          <CalendarDays aria-hidden /> <span className={label}>Today</span>
        </NavLink>
        <Link
          className={link}
          title={tooltip("Meetings")}
          to="/home#home-recaps"
        >
          <NotebookText aria-hidden /> <span className={label}>Meetings</span>
        </Link>
        <Link
          className={link}
          title={tooltip("Follow-ups")}
          to="/home#home-followups"
        >
          <CircleCheck aria-hidden /> <span className={label}>Follow-ups</span>
        </Link>
        <Link className={link} title={tooltip("Clients")} to="/clients">
          <Users aria-hidden /> <span className={label}>Clients</span>
        </Link>
      </nav>
      {clients.length > 0 && (
        <nav
          aria-label="Recent clients"
          className={cx(
            "workspace-rail-recents mt-3 grid gap-0.5",
            collapsed && "border-(--workspace-line) border-t pt-2"
          )}
        >
          <p
            className={cx(
              "text-(color:--workspace-secondary) px-2 pt-1 font-semibold text-[10px] uppercase tracking-wide",
              collapsed && "sr-only"
            )}
          >
            Recent clients
          </p>
          {clients.slice(0, 3).map((client) => (
            <Link
              className={link}
              key={client.id}
              title={client.name}
              to={`/clients/${client.id}`}
            >
              {collapsed ? (
                <span
                  aria-hidden
                  className="grid size-5 shrink-0 place-items-center rounded bg-(--workspace-tint) text-[9px]"
                >
                  {getInitials(client.name)}
                </span>
              ) : (
                <span
                  aria-hidden
                  className="ml-0.5 size-2 shrink-0 rounded-xs bg-(--workspace-link)"
                />
              )}
              <span className={label}>{client.name}</span>
            </Link>
          ))}
        </nav>
      )}
      <div className="workspace-rail-footer mt-auto pt-6">
        <nav aria-label="Workspace settings" className="grid gap-0.5">
          {canManage && (
            <>
              <Link
                className={link}
                title={tooltip("Add client")}
                to="/clients/add"
              >
                <Plus aria-hidden /> <span className={label}>Add client</span>
              </Link>
              <button
                className={link}
                onClick={onInvite}
                title={tooltip("Invite team")}
                type="button"
              >
                <Users aria-hidden /> <span className={label}>Invite team</span>
              </button>
            </>
          )}
          <NavLink className={link} title={tooltip("Settings")} to="/settings">
            <Settings aria-hidden /> <span className={label}>Settings</span>
          </NavLink>
        </nav>
        <div
          className={cx(
            "workspace-rail-profile mt-1.5 flex items-center gap-2 border-(--workspace-line) border-t px-1 pt-2",
            collapsed && "flex-col"
          )}
        >
          <Avatar
            className="size-7 shrink-0 border-0! bg-(--workspace-tint) text-[10px] shadow-none!"
            image={profileImage}
            name={name}
            size={28}
          />
          <span
            className={cx("min-w-0 flex-1 font-semibold text-[11px]", label)}
            title={name}
          >
            {name}
          </span>
          <button
            aria-label="Sign out"
            className="grid size-7 shrink-0 place-items-center rounded-lg hover:bg-(--workspace-hover)"
            onClick={onSignOut}
            title={tooltip("Sign out")}
            type="button"
          >
            <LogOut aria-hidden size={14} />
          </button>
        </div>
      </div>
    </aside>
  );
}
