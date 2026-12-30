import { isTauri } from "@tauri-apps/api/core";
import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { openUrl } from "@tauri-apps/plugin-opener";
import { authClient, signIn } from "./auth-client";
import { beginIntent, consumeIntent } from "./oauth-intent";
import { storeSessionToken } from "./session-token";

export async function startOAuth(provider: "google" | "github") {
  const result = await signIn.social({
    provider,
    callbackURL: beginIntent(localStorage),
    disableRedirect: true,
  });
  if (!result.data?.url) {
    throw new Error("Missing provider URL");
  }
  const url = new URL(result.data.url);
  const origin =
    provider === "google"
      ? "https://accounts.google.com"
      : "https://github.com";
  if (url.origin !== origin) {
    throw new Error("Unexpected provider URL");
  }
  await openUrl(url.href);
}

async function verifyCallback(token: string, onLogin: () => void) {
  try {
    const res = await authClient.getSession({
      fetchOptions: { headers: { Authorization: `Bearer ${token}` } },
    });
    if (res.data?.user) {
      await storeSessionToken(token);
      onLogin();
      return;
    }
  } catch {
    // Do not log credentials or callback URLs.
  }
  window.location.replace("/login?error=oauth_verification_failed");
}

function receive(urls: string[], onLogin: () => void) {
  for (const url of urls) {
    const token = consumeIntent(localStorage, url);
    if (token) {
      verifyCallback(token, onLogin).catch(() => undefined);
      return;
    }
  }
}

export function initAuthDeepLink(onLogin: () => void) {
  if (!isTauri() || window.location.pathname === "/overlay") {
    return;
  }
  // Subscribe first so a callback arriving during startup cannot be missed.
  onOpenUrl((urls) => receive(urls, onLogin))
    .then(() => getCurrent())
    .then((urls) => receive(urls ?? [], onLogin))
    .catch(() => console.warn("Desktop sign-in callbacks unavailable"));
}
