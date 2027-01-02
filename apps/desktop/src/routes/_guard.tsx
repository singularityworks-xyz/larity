import type { LoaderFunctionArgs } from "react-router-dom";
import { redirect } from "react-router-dom";
import type { SessionStatus } from "../features/meetings/use-meeting-session-status";
import { ApiError, api } from "../lib/api";
import { authClient } from "../lib/auth-client";
import { queryClient } from "../lib/query";
import {
  clearStoredSessionToken,
  getStoredSessionToken,
} from "../lib/session-token";

let identity: string | undefined;
async function validatedUser() {
  const token = getStoredSessionToken();
  const unavailable =
    "Unable to verify your session. Check your connection and retry.";
  const { data, error } = await authClient.getSession().catch(() => {
    throw new Error(unavailable);
  });
  if (error && error.status !== 401) {
    throw new Error(unavailable);
  }
  if (!data?.user && token && token === getStoredSessionToken()) {
    await clearStoredSessionToken();
  }
  const user = data?.user as { id: string; orgId?: string } | undefined;
  const next = user ? JSON.stringify([user.id, user.orgId]) : undefined;
  if (identity && identity !== next) {
    await queryClient.cancelQueries();
    queryClient.clear();
  }
  identity = next;
  return user;
}
export async function authGateLoader() {
  if (!(await validatedUser())) {
    throw redirect("/welcome");
  }
  return null;
}
export async function rootIndexLoader(): Promise<never> {
  throw redirect((await validatedUser()) ? "/home" : "/welcome");
}
export async function guestOnlyLoader() {
  if (await validatedUser()) {
    throw redirect("/home");
  }
  return null;
}
export async function onboardingLoader() {
  const user = await validatedUser();
  if (!user) {
    throw redirect("/welcome");
  }
  return { hasOrg: Boolean(user.orgId) };
}

export async function liveSessionLoader({
  params,
  request,
}: LoaderFunctionArgs) {
  const user = await validatedUser();
  if (!user) {
    throw redirect("/welcome");
  }
  const id = encodeURIComponent(params.sessionId ?? "");
  try {
    const status = await api.get<SessionStatus>(
      `/meeting-session/${id}/status`,
      { signal: request.signal }
    );
    return { userId: user.id, status };
  } catch (error) {
    if (error instanceof ApiError && [403, 404].includes(error.status)) {
      throw redirect("/meetings/join");
    }
    throw error;
  }
}
