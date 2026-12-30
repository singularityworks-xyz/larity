import { redirect } from "react-router-dom";
import { authClient } from "../lib/auth-client";
import {
  clearStoredSessionToken,
  getStoredSessionToken,
} from "../lib/session-token";

async function validatedUser() {
  const token = getStoredSessionToken();
  const { data, error } = await authClient.getSession();
  if (error && error.status !== 401) {
    throw new Error(
      "Unable to verify your session. Check your connection and retry."
    );
  }
  if (!data?.user && token && token === getStoredSessionToken()) {
    await clearStoredSessionToken();
  }
  return data?.user;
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
  if ((user as { orgId?: string }).orgId) {
    throw redirect("/home");
  }
  return null;
}
