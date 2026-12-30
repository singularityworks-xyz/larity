import { MotionConfig } from "motion/react";
import { hydrateSession } from "./lib/session-token";
import "./styles/globals.css";
import { QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import ReactDOM from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import App from "./app";
import { AppErrorBoundary } from "./components/app-error-boundary";
import { RouteErrorBoundary } from "./components/route-error-boundary";
import { ThemeProvider } from "./components/theme-provider";

const LoginPage = React.lazy(async () => ({
  default: (await import("./features/auth/login-page")).LoginPage,
}));
const RegisterPage = React.lazy(async () => ({
  default: (await import("./features/auth/register-page")).RegisterPage,
}));
const WelcomePage = React.lazy(async () => ({
  default: (await import("./features/auth/welcome-page")).WelcomePage,
}));
const AddClientPage = React.lazy(async () => ({
  default: (await import("./features/clients/add-page")).AddClientPage,
}));
const ClientsPage = React.lazy(async () => ({
  default: (await import("./features/clients/clients-page")).ClientsPage,
}));
const ClientDetailPage = React.lazy(async () => ({
  default: (await import("./features/clients/detail-page")).ClientDetailPage,
}));
const HomePage = React.lazy(async () => ({
  default: (await import("./features/home/home-page")).HomePage,
}));
const MeetingPage = React.lazy(async () => ({
  default: (await import("./features/meetings/live/meeting-page")).MeetingPage,
}));
const MeetingPostPage = React.lazy(async () => ({
  default: (await import("./features/meetings/review/meeting-post-page"))
    .MeetingPostPage,
}));
const MeetingBriefPage = React.lazy(async () => ({
  default: (await import("./features/meetings/setup/brief-page"))
    .MeetingBriefPage,
}));
const JoinMeetingPage = React.lazy(async () => ({
  default: (await import("./features/meetings/setup/join-page"))
    .JoinMeetingPage,
}));
const StartMeetingPage = React.lazy(async () => ({
  default: (await import("./features/meetings/setup/start-page"))
    .StartMeetingPage,
}));
const WaitingRoomPage = React.lazy(async () => ({
  default: (await import("./features/meetings/setup/waiting-room-page"))
    .WaitingRoomPage,
}));
const OnboardingPage = React.lazy(async () => ({
  default: (await import("./features/onboarding/onboarding-page"))
    .OnboardingPage,
}));
const SettingsPage = React.lazy(async () => ({
  default: (await import("./features/settings/settings-page")).SettingsPage,
}));

import { initAuthDeepLink } from "./lib/auth-deeplink";
import { queryClient } from "./lib/query";
import {
  authGateLoader,
  guestOnlyLoader,
  liveSessionLoader,
  onboardingLoader,
  rootIndexLoader,
} from "./routes/_guard";

import { AuthGuardSkeleton } from "./routes/shared";

async function start() {
  window.addEventListener(
    "larity:vault-unavailable",
    () => {
      const notice = document.createElement("button");
      notice.className =
        "fixed inset-x-2 bottom-2 z-50 rounded bg-amber-100 p-3 text-black";
      notice.type = "button";
      notice.textContent =
        "System credential storage unavailable. Sign-in may not persist. Dismiss";
      notice.onclick = () => notice.remove();
      document.body.append(notice);
    },
    { once: true }
  );
  await hydrateSession();
  const router = createBrowserRouter([
    {
      path: "/welcome",
      errorElement: <RouteErrorBoundary />,
      loader: guestOnlyLoader,
      element: <WelcomePage />,
    },
    {
      path: "/login",
      errorElement: <RouteErrorBoundary />,
      loader: guestOnlyLoader,
      element: <LoginPage />,
    },
    {
      path: "/register",
      errorElement: <RouteErrorBoundary />,
      loader: guestOnlyLoader,
      element: <RegisterPage />,
    },
    {
      path: "/onboarding",
      errorElement: <RouteErrorBoundary />,
      loader: onboardingLoader,
      element: <OnboardingPage />,
    },
    {
      path: "/",
      element: <App />,
      errorElement: <RouteErrorBoundary />,
      children: [
        {
          index: true,
          loader: rootIndexLoader,
          element: <React.Fragment />,
        },
        {
          path: "home",
          loader: authGateLoader,
          element: (
            <AuthGuardSkeleton>
              <HomePage />
            </AuthGuardSkeleton>
          ),
        },
        {
          path: "clients",
          loader: authGateLoader,
          element: (
            <AuthGuardSkeleton>
              <ClientsPage />
            </AuthGuardSkeleton>
          ),
        },
        {
          path: "clients/:clientId",
          loader: authGateLoader,
          element: (
            <AuthGuardSkeleton>
              <ClientDetailPage />
            </AuthGuardSkeleton>
          ),
        },
        {
          path: "clients/add",
          loader: authGateLoader,
          element: (
            <AuthGuardSkeleton>
              <AddClientPage />
            </AuthGuardSkeleton>
          ),
        },
        {
          path: "meetings/start",
          loader: authGateLoader,
          element: (
            <AuthGuardSkeleton>
              <StartMeetingPage />
            </AuthGuardSkeleton>
          ),
        },
        {
          path: "meetings/join",
          loader: authGateLoader,
          element: (
            <AuthGuardSkeleton>
              <JoinMeetingPage />
            </AuthGuardSkeleton>
          ),
        },
        {
          path: "meeting/:sessionId/waiting-room",
          loader: authGateLoader,
          element: (
            <AuthGuardSkeleton>
              <WaitingRoomPage />
            </AuthGuardSkeleton>
          ),
        },
        {
          path: "meetings/:meetingId/brief",
          loader: authGateLoader,
          element: (
            <AuthGuardSkeleton>
              <MeetingBriefPage />
            </AuthGuardSkeleton>
          ),
        },
        {
          path: "meeting/:sessionId",
          loader: liveSessionLoader,
          element: (
            <AuthGuardSkeleton>
              <MeetingPage />
            </AuthGuardSkeleton>
          ),
        },
        {
          path: "meeting-post/:meetingId",
          loader: authGateLoader,
          element: (
            <AuthGuardSkeleton>
              <MeetingPostPage />
            </AuthGuardSkeleton>
          ),
        },
        {
          path: "settings",
          loader: authGateLoader,
          element: (
            <AuthGuardSkeleton>
              <SettingsPage />
            </AuthGuardSkeleton>
          ),
        },
      ],
    },
  ]);

  window.addEventListener("larity:expired", () => {
    router.navigate("/login", { replace: true }).catch(() => undefined);
  });
  initAuthDeepLink((result) => {
    router
      .navigate(
        result === "signed-in" ? "/" : "/login?error=oauth_verification_failed",
        { replace: true }
      )
      .catch(() => undefined);
  });

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <AppErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <MotionConfig reducedMotion="user">
            <ThemeProvider>
              <React.Suspense fallback={<p role="status">Loading…</p>}>
                <RouterProvider router={router} />
              </React.Suspense>
            </ThemeProvider>
          </MotionConfig>
        </QueryClientProvider>
      </AppErrorBoundary>
    </React.StrictMode>
  );
}
start().catch(() => {
  document.body.textContent = "Unable to start Larity. Please reopen the app.";
});
