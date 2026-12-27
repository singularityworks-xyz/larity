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
if (!policy.includes("connect-src ")) {
  throw new Error("Missing desktop connection policy");
}
config.app.security.csp = policy.replace(
  /connect-src [^;]+;/,
  `connect-src 'self' ipc: http://ipc.localhost ${control} ${control.replace("https:", "wss:")} ${realtime};`
);
writeFileSync(file, JSON.stringify(config, null, 2));
