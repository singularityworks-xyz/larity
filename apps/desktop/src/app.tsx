import { useLayoutEffect, useRef } from "react";
import {
  Link,
  matchPath,
  Outlet,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { TitleBar } from "./components/title-bar";
import { useAuthSession } from "./features/auth/use-session";
import { useNotifications } from "./hooks/use-notifications";
import { signOut } from "./lib/auth-client";
import { queryClient } from "./lib/query";
import { clearStoredSessionToken } from "./lib/session-token";
import { cx } from "./lib/ui";
import { sizeAuthWindow } from "./lib/window";

function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const session = useAuthSession();
  const frame = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    sizeAuthWindow(null);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Each route opens at the top of the shared scroll frame.
  useLayoutEffect(() => {
    frame.current?.scrollTo(0, 0);
  }, [location.pathname]);

  useNotifications(session.user?.id, session.data?.session?.token);

  async function signOutOfWorkspace() {
    try {
      await signOut();
    } finally {
      await queryClient.cancelQueries();
      queryClient.clear();
      await clearStoredSessionToken();
      navigate("/login");
    }
  }

  const windowClass =
    "desktop-window h-dvh rounded-[14px] [clip-path:inset(0_round_14px)]";
  if (
    ["/home", "/meetings", "/meetings/start", "/settings"].includes(
      location.pathname
    ) ||
    matchPath("/clients/*", location.pathname) ||
    matchPath("/meeting/:sessionId/waiting-room", location.pathname) ||
    matchPath("/meeting/:sessionId", location.pathname) ||
    matchPath("/meeting-post/:meetingId", location.pathname)
  ) {
    return (
      <div className={cx(windowClass, "overflow-clip")} ref={frame}>
        <TitleBar portrait />
        <Outlet context={signOutOfWorkspace} />
      </div>
    );
  }

  const navLinkClass = (path: string) =>
    cx(
      "text-[11px] font-medium leading-none no-underline transition-colors duration-150 [-webkit-app-region:no-drag] [app-region:no-drag]",
      location.pathname === path
        ? "text-fg"
        : "text-[rgba(161,161,161,0.5)] hover:text-neutral-900"
    );

  return (
    <div
      className={cx(windowClass, "overflow-y-auto bg-bg font-sans text-fg")}
      ref={frame}
    >
      <TitleBar>
        <Link className={navLinkClass("/home")} to="/home">
          Home
        </Link>
        <Link className={navLinkClass("/settings")} to="/settings">
          Settings
        </Link>
        {session.user &&
        !matchPath("/meeting/:sessionId", location.pathname) ? (
          <button
            className="ml-auto font-medium text-[11px] text-[rgba(161,161,161,0.5)] leading-none transition-colors duration-150 [-webkit-app-region:no-drag] [app-region:no-drag] hover:text-neutral-900"
            onClick={signOutOfWorkspace}
            type="button"
          >
            Sign Out
          </button>
        ) : null}
      </TitleBar>
      <div className="mx-auto w-full max-w-[1280px] px-6 pt-9 pb-8">
        <Outlet />
      </div>
    </div>
  );
}

export default App;
