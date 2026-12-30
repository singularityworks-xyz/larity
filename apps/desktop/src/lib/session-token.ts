import { invoke, isTauri } from "@tauri-apps/api/core";
import { CONTROL_URL } from "./env";

import { createSessionVault } from "./session-vault";

const vault = createSessionVault({
  storage: () => localStorage,
  origin: CONTROL_URL,
  credential: (operation, token) => {
    if (!isTauri()) {
      return Promise.reject(new Error("Native vault unavailable"));
    }
    return invoke<string | null>("session_credential", {
      origin: CONTROL_URL,
      operation,
      token,
    });
  },
  unavailable: () =>
    window.dispatchEvent(new Event("larity:vault-unavailable")),
});
export const hydrateSession = vault.hydrate;
export const getStoredSessionToken = vault.read;
export function storeSessionToken(token: string) {
  return vault.save(token);
}
export function clearStoredSessionToken() {
  return vault.save(null);
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export function isValidCallbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "larity:" &&
      parsed.host === "auth" &&
      parsed.pathname === "/callback"
    );
  } catch {
    return false;
  }
}

export function parseCallbackToken(url: string): string | null {
  try {
    const parsed = new URL(url);
    const token = parsed.searchParams.get("token");
    if (!(token && TOKEN_PATTERN.test(token))) {
      return null;
    }
    if (token.length < 32 || token.length > 512) {
      return null;
    }
    return token;
  } catch {
    return null;
  }
}
