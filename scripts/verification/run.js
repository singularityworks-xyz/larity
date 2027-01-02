import { spawnSync } from "node:child_process";
import { file as bunFile } from "bun";

const cases = {
  batch: 1,
  "brief-probe.case": 2,
  capture: 1,
  "commitment-replay.case": 1,
  decisions: 1,
  finals: 3,
  history: 2,
  memory: 1,
  preload: 1,
  reconnect: 1,
  "recording-burst.case": 2,
  repro: 1,
  speakers: 1,
  "summary-probe.case": 5,
  timeout: 2,
  "transcribe-probe.case": 2,
};
const target = process.argv.includes("--target");
if (target) {
  cases["grounded-commitments.case"] = 3;
}
if (
  await bunFile(
    "packages/meeting-mode/src/analysis/live/tier2-enrichment.ts"
  ).exists()
) {
  cases.enrichment = 1;
} else {
  console.log(
    "Clef fallback unavailable on this revision. Run separately on PR #85."
  );
}
let verified = 0;
for (const [probe, count] of Object.entries(cases)) {
  const file = `./scripts/verification/probes/${probe}.js`;
  const args = probe.endsWith(".case") ? ["test", file] : [file];
  const result = spawnSync(process.execPath, args, {
    timeout: 20_000,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      LOG_LEVEL: "silent",
      VITE_LOG_LEVEL: "silent",
      DATABASE_URL: "postgresql://unit:unit@127.0.0.1:1/unused",
      REDIS_URL: "redis://127.0.0.1:1",
      VERIFY_TARGET: target ? "1" : "0",
    },
  });
  const actual = result.stdout.match(/^OBSERVED /gm)?.length ?? 0;
  console.log(probe, `${actual}/${count}`, "exit", result.status);
  if (result.status === 0 && actual === count) {
    verified++;
  } else {
    console.error(result.error ?? result.stderr, result.stdout);
  }
}
const total = Object.keys(cases).length;
console.log(
  target ? "Release invariants" : "Baseline reproductions only",
  `${verified}/${total}`
);
if (verified !== total) {
  process.exitCode = 1;
}
