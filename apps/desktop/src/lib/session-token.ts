import { invoke, isTauri } from "@tauri-apps/api/core";
import { CONTROL_URL } from "./env";
import { cancelIntent } from "./oauth-intent";
import { queryClient } from "./query";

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
  queryClient.clear();
  return vault.save(token);
}
export function clearStoredSessionToken() {
  cancelIntent();
  queryClient.clear();
  return vault.save(null);
}
