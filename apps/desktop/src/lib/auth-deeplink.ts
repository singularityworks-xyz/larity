import { isTauri } from "@tauri-apps/api/core";
import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { openUrl } from "@tauri-apps/plugin-opener";
import { authClient, signIn } from "./auth-client";
import {
  beginIntent,
  cancelIntent,
  consumeIntent,
  intentGeneration,
} from "./oauth-intent";
import { getStoredSessionToken, storeSessionToken } from "./session-token";

export async function startOAuth(provider: "google" | "github") {
  const callbackURL = beginIntent(localStorage);
  const generation = intentGeneration();
  try {
    const result = await signIn.social({
      provider,
      callbackURL,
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
    if (intentGeneration() === generation) {
      await openUrl(url.href);
    }
  } catch (error) {
    if (intentGeneration() === generation) {
      cancelIntent();
    }
    throw error;
  }
}

type AuthResult = "signed-in" | "failed";

export async function verifyCallback(
  token: string,
  onResult: (result: AuthResult) => void
) {
  const generation = intentGeneration();
  try {
    // Override Better Auth's stored bearer rather than merging two headers.
    const res = await authClient.getSession({
      fetchOptions: { auth: { type: "Bearer", token }, credentials: "omit" },
    });
    if (generation !== intentGeneration()) {
      return;
    }
    // The callback holds the signed session cookie. The session API returns
    // the same token without its signature.
    if (res.data?.user && res.data.session?.token === token.split(".")[0]) {
      await storeSessionToken(token);
      if (getStoredSessionToken() === token) {
        onResult("signed-in");
      }
      return;
    }
  } catch {
    // Do not log credentials or callback URLs.
  }
  if (generation === intentGeneration()) {
    onResult("failed");
  }
}

function receive(urls: string[], onResult: (result: AuthResult) => void) {
  for (const url of urls) {
    const callback = consumeIntent(localStorage, url);
    if (!callback) {
      continue;
    }
    if (callback.token) {
      verifyCallback(callback.token, onResult).catch(() => undefined);
    } else {
      onResult("failed");
    }
    return;
  }
}

export function initAuthDeepLink(onResult: (result: AuthResult) => void) {
  if (!isTauri()) {
    return;
  }
  // Subscribe first so a callback arriving during startup cannot be missed.
  onOpenUrl((urls) => receive(urls, onResult))
    .then(() => getCurrent())
    .then((urls) => receive(urls ?? [], onResult))
    .catch(() => console.warn("Desktop sign-in callbacks unavailable"));
}
