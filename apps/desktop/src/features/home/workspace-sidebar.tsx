import {
  CalendarDays,
  CircleCheck,
  LogOut,
  NotebookText,
  Plus,
  Settings,
  Users,
} from "lucide-react";
import { Link } from "react-router-dom";
import { getInitials } from "../../components/avatar";
import type { Client } from "../clients/types";

export function WorkspaceSidebar({
  canManage,
  clients,
  name,
  orgName,
  onInvite,
  onSignOut,
}: {
  canManage: boolean;
  clients: Client[];
  name: string;
  orgName: string;
  onInvite: () => void;
  onSignOut: () => Promise<void>;
}) {
  const link =
    "flex min-h-8 items-center gap-2 rounded-lg px-2 font-medium text-xs hover:bg-[var(--workspace-hover,#ffffff59)] [&>svg]:size-3.5 [&>svg]:shrink-0";
  return (
    <aside
      aria-label="Workspace"
      className="flex min-w-0 flex-col gap-0.5 px-3 pt-11 pb-3 text-[var(--workspace-ink,#253d31)]"
    >
      <Link
        aria-label="Larity home"
        className="mx-1.5 mb-3 flex items-center gap-2 font-['Space_Grotesk'] font-medium text-[21px] text-[var(--workspace-ink,#1c251e)] tracking-tight"
        to="/home"
      >
        <svg
          aria-hidden="true"
          className="h-auto w-[18px] shrink-0 text-[var(--workspace-secondary,#225342)]"
          fill="currentColor"
          viewBox="0 0 36 33"
        >
          <path
            d="M13 7C13 8.10457 13.8954 9 15 9H25C26.1046 9 27 9.89543 27 11V15C27 16.1046 27.8954 17 29 17H34C35.1046 17 36 17.8954 36 19V30C36 31.6569 34.6569 33 33 33H3C1.34315 33 0 31.6569 0 30V3C0 1.34315 1.34315 0 3 0H11C12.1046 0 13 0.895431 13 2V7Z M5 5H8Q9 5 9 6V24H27V23Q27 22 28 22H30Q31 22 31 23V28Q31 29 30 29H5Q4 29 4 28V6Q4 5 5 5Z M13 13H16V17H13Z M20 13H23V17H20Z"
            fillRule="evenodd"
          />
        </svg>
        Larity
      </Link>
      <div className="mb-3 flex items-center gap-2 rounded-lg border border-[var(--workspace-line,#ffffff80)] bg-[var(--workspace-tint,#ffffff73)] p-1.5 font-semibold text-xs">
        <span className="grid size-5 shrink-0 place-items-center rounded bg-[var(--workspace-tint,#dceadd)] text-[9px] text-[var(--workspace-secondary,#285942)]">
          {getInitials(orgName)}
        </span>
        <span className="truncate" title={orgName}>
          {orgName}
        </span>
      </div>
      <p className="px-2 pb-1 font-semibold text-[10px] text-[var(--workspace-secondary,#3c5346)] uppercase tracking-wide">
        Workspace
      </p>
      <nav aria-label="Home navigation" className="grid gap-0.5">
        <Link
          aria-current="page"
          className="flex min-h-8 items-center gap-2 rounded-full bg-[var(--workspace-strong,#1d342b)] px-2 font-semibold text-white text-xs"
          to="/home"
        >
          <CalendarDays size={14} /> Today
        </Link>
        <a className={link} href="#home-recaps">
          <NotebookText /> Meetings
        </a>
        <a className={link} href="#home-followups">
          <CircleCheck /> Follow-ups
        </a>
        <Link className={link} to="/clients">
          <Users /> Clients
        </Link>
      </nav>
      {clients.length > 0 && (
        <div className="mt-3 grid gap-0.5">
          <p className="px-2 pt-1 font-semibold text-[10px] text-[var(--workspace-secondary,#3c5346)] uppercase tracking-wide">
            Recent clients
          </p>
          {clients.slice(0, 3).map((client) => (
            <Link className={link} key={client.id} to={`/clients/${client.id}`}>
              <span className="ml-0.5 size-2 shrink-0 rounded-xs bg-[var(--workspace-strong,#4d7963)]" />
              <span className="truncate" title={client.name}>
                {client.name}
              </span>
            </Link>
          ))}
        </div>
      )}
      <div className="mt-auto pt-6">
        <nav aria-label="Workspace settings" className="grid gap-0.5">
          {canManage && (
            <>
              <Link className={link} to="/clients/add">
                <Plus /> Add client
              </Link>
              <button className={link} onClick={onInvite} type="button">
                <Users /> Invite team
              </button>
            </>
          )}
          <Link className={link} to="/settings">
            <Settings /> Settings
          </Link>
        </nav>
        <div className="mt-1.5 flex items-center gap-2 border-[#365343]/25 border-t px-1 pt-2">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-[var(--workspace-tint,#d9e6d9)] font-semibold text-[10px] text-[var(--workspace-ink,#183b2b)]">
            {getInitials(name)}
          </span>
          <span
            className="min-w-0 flex-1 truncate font-semibold text-[11px]"
            title={name}
          >
            {name}
          </span>
          <button
            aria-label="Sign out"
            className="shrink-0 rounded p-1 hover:bg-[var(--workspace-hover,#ffffff59)]"
            onClick={onSignOut}
            type="button"
          >
            <LogOut size={14} />
          </button>
        </div>
      </div>
    </aside>
  );
}
