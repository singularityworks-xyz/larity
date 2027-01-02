import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

// Registry scenarios replace process-wide timers and service modules. Keep the
// fakes out of the other realtime tests and fail if any scenario stalls.
for (const scenario of [
  "owner cache",
  "failed takeover",
  "parallel scopes",
  "independent uploads",
  "paced cancellation",
  "restoring analysis",
  "abandoned meeting",
  "drain on takeover",
  "drain during restore",
  "failed ledger",
  "failed startup drain",
  "one failed channel",
  "failed audio end",
  "failed incomplete end",
  "incomplete tail",
  "late incomplete tail",
  "leave during failed end",
  "invalid second audio end",
  "lease loss during end",
  "late audio during end",
  "successful audio end",
  "shutdown during drain",
  "failed shutdown upload",
  "late heartbeat",
  "late admission",
  "lease loss",
  "long drain",
]) {
  test(`recording ownership — ${scenario}`, () => {
    const run = spawnSync(
      process.execPath,
      ["--no-env-file", "registry.fixture.ts", scenario],
      {
        cwd: import.meta.dir,
        env: { LOG_LEVEL: "silent" },
        timeout: 3000,
      }
    );
    expect(run.status, run.stderr.toString() || run.error?.message).toBe(0);
  });
}
