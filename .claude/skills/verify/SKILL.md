---
name: verify
description: Drive Larity's desktop audio WebSocket, isolated service checks and regression fixtures before merging meeting changes.
---

## Setup

Run from the repository root in a fresh worktree with Bun and Docker.
Install with `bun install --frozen-lockfile`, then run
`DATABASE_URL=postgresql://unit:unit@127.0.0.1:1/unused bun run db:gen`.
Use no application secrets or meeting data.

## Drive and observe

1. Run `bun scripts/verification/replay.js`. The desktop client opens a loopback WebSocket. Expect exactly 80 ordered, byte-identical channel frames across speech-like tones, silence and overlap. The process closes the server.
2. Run `bash scripts/verification/services.sh`. Expect a vector distance of zero and a retrieved object matching the queued key. The script allocates separate ports and removes its own Compose stack on exit.
3. Run `bun scripts/verification/run.js`. Expect every applicable reproduction to match the recorded baseline. Run `bun scripts/verification/run.js --target` to check desired outcomes. A nonzero exit here blocks release certification. Run the Clef case from the checkout containing the adapter using the absolute path to this checkout's probes/enrichment.js under scripts/verification.
4. Run `DATABASE_URL=postgresql://unit:unit@127.0.0.1:1/unused bun test` and `bun run lint`. Record the revision, counts, skips, and failure output.

5. Run `MEETINGS=5 SECONDS_TO_RUN=6 bash scripts/verification/services.sh capacity` for the CI smoke workload. Run `bash scripts/verification/services.sh capacity` for the 100-meeting exercise. Require zero failures and overload recovery. See the capacity drill in the production refactor plan for soak prerequisites.

## Boundaries

The probes run in separate processes because they replace module dependencies.
A baseline pass reproduces known defects. As fixes land, replace each corresponding baseline comparison with its verified target and keep the regression.
Synthetic replay cannot certify native devices, model quality, live latency or provider spend.
