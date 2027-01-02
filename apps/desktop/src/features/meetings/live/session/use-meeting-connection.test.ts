import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

// The fixture replaces React and the native audio bridge inside its own process.
for (const scenario of ["settings", "cancel", "replace", "devices"]) {
  test(`meeting connection keeps a single transport and capture during ${scenario}`, () => {
    const run = spawnSync(
      process.execPath,
      ["--no-env-file", "meeting-connection.fixture.ts", scenario],
      {
        cwd: import.meta.dir,
        env: { LOG_LEVEL: "silent" },
        timeout: 3000,
      }
    );
    expect(run.status, run.stderr.toString() || run.error?.message).toBe(0);
  });
}
