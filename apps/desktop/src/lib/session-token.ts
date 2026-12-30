import { invoke, isTauri } from "@tauri-apps/api/core";
import { CONTROL_URL } from "./env";

const marker = `larity.vault.${CONTROL_URL}`;
let current: string | null = null;
let writes: Promise<void> = Promise.resolve();

function credential(operation: "read" | "write" | "clear", token?: string) {
  return invoke<string | null>("session_credential", {
    origin: CONTROL_URL,
    operation,
    token,
  });
}

export function getStoredSessionToken() {
  return current;
}

function save(token: string | null) {
  current = token;
  writes = writes.then(async () => {
    try {
      localStorage.removeItem(marker);
      localStorage.removeItem("larity.session-token");
      if (!isTauri()) {
        return;
      }
      if (token) {
        await credential("write", token);
        if (current === token) {
          localStorage.setItem(marker, "1");
        }
      } else {
        await credential("clear");
      }
    } catch {
      window.dispatchEvent(new Event("larity:vault-unavailable"));
    }
  });
  return writes;
}

export async function hydrateSession() {
  try {
    const legacy = localStorage.getItem("larity.session-token");
    if (legacy) {
      await save(legacy);
      return;
    }
    if (isTauri() && localStorage.getItem(marker)) {
      current = await credential("read");
    }
  } catch {
    window.dispatchEvent(new Event("larity:vault-unavailable"));
  }
}
export function storeSessionToken(token: string) {
  return save(token);
}
export function clearStoredSessionToken() {
  return save(null);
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
