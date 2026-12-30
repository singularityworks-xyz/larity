import { invoke, isTauri } from "@tauri-apps/api/core";
import { CONTROL_URL } from "./env";
import { cancelIntent } from "./oauth-intent";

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
    globalThis.window?.dispatchEvent(new Event("larity:vault-unavailable")),
});
export const hydrateSession = vault.hydrate;
export const getStoredSessionToken = vault.read;
export function storeSessionToken(token: string) {
  cancelIntent();
  return vault.save(token);
}
export function clearStoredSessionToken() {
  cancelIntent();
  return vault.save(null);
}
