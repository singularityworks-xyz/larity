import { readFileSync, writeFileSync } from "node:fs";

function origin(name, protocol) {
  const url = new URL(process.env[name]);
  if (url.protocol !== protocol || url.href !== `${url.origin}/`) {
    throw new Error(`Expected a secure origin for ${name}`);
  }
  return url.origin;
}
const file = "apps/desktop/src-tauri/tauri.conf.json";
const config = JSON.parse(readFileSync(file, "utf8"));
if (
  process.env.GITHUB_REF_NAME !== `v${config.version}` ||
  !/^\d+\.\d+\.\d+$/.test(config.version)
) {
  throw new Error("Tag must match the desktop version");
}
const control = origin("VITE_CONTROL_URL", "https:");
const realtime = origin("VITE_WS_URL", "wss:");
const policy = config.app.security.csp;
if (!/connect-src [^;]+;/.test(policy)) {
  throw new Error("Missing desktop connection policy");
}
config.app.security.csp = policy.replace(
  /connect-src [^;]+;/,
  `connect-src 'self' ipc: http://ipc.localhost ${control} ${control.replace("https:", "wss:")} ${realtime};`
);
// The native HTTP plugin has a separate allowlist from the WebView CSP.
const scopeFile = "apps/desktop/src-tauri/capabilities/default.json";
const capabilities = JSON.parse(readFileSync(scopeFile, "utf8"));
for (const label of ["main", "meeting-overlay"]) {
  const capability = capabilities.find((item) => item.windows.includes(label));
  const http = capability?.permissions.filter(
    (permission) => permission.identifier === "http:default"
  );
  if (http?.length !== 1) {
    throw new Error(`Missing or ambiguous HTTP scope for ${label}`);
  }
  http[0].allow = [{ url: `${control}/*` }];
}
writeFileSync(scopeFile, JSON.stringify(capabilities, null, 2));
writeFileSync(file, JSON.stringify(config, null, 2));
