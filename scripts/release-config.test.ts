import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("release CSP and the main HTTP scope use the selected origins", () => {
  const dir = mkdtempSync(join(tmpdir(), "larity-release-"));
  const path = "apps/desktop/src-tauri";
  const read = (name: string) =>
    JSON.parse(readFileSync(join(dir, path, name), "utf8"));
  try {
    mkdirSync(join(dir, path), { recursive: true });
    for (const file of ["tauri.conf.json", "capabilities"]) {
      cpSync(join(import.meta.dir, "..", path, file), join(dir, path, file), {
        recursive: true,
      });
    }
    const run = (control: string) =>
      spawnSync("node", [join(import.meta.dir, "release-config.mjs")], {
        cwd: dir,
        env: {
          ...process.env,
          GITHUB_REF_NAME: `v${read("tauri.conf.json").version}`,
          VITE_CONTROL_URL: control,
          VITE_WS_URL: "wss://live.example.org",
        },
      });
    expect(run("http://localhost:3000").status).not.toBe(0);
    for (const origin of [
      "https://control.example.org",
      "https://second.example.org:8443",
    ]) {
      expect(run(origin).status).toBe(0);
      const policy = read("tauri.conf.json").app.security.csp;
      expect(policy).toContain(
        `${origin} ${origin.replace("https:", "wss:")} wss://live.example.org;`
      );
      const scopes = read("capabilities/default.json");
      expect(scopes).toHaveLength(2);
      expect(
        scopes[1].permissions.every((item: unknown) => typeof item === "string")
      ).toBe(true);
      for (const scope of scopes.slice(0, 1)) {
        expect(scope.permissions).toContainEqual({
          identifier: "http:default",
          allow: [{ url: `${origin}/*` }],
        });
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
