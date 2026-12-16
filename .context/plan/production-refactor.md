# Production refactor

Start each branch from the previous merged main. Record verification in the PR and the decision log. Keep main builds on commit-specific tags. An explicit Images workflow dispatch on main with promotion enabled updates production tags and calls Dokploy after scans and smoke tests. Do not promote intermediate builds.

| Branch | Required evidence |
| --- | --- |
| test/production-verification | Baseline reproductions, failing target checks, loopback and isolated storage |
| refactor/meeting-domain | Legal transitions, fenced ownership, durable outbox and tenant boundaries |
| feat/reliable-audio-transport | Sequence gaps, durable acknowledgements and three-platform hardware matrix |
| refactor/live-runtime | Single owner, reconnect, bounded queues, draining and recovery |
| refactor/transcript-engine | Corrections, multilingual turns and speaker attribution |
| refactor/live-intelligence | Blinded precision, timely recall, recipients and cost |
| refactor/organizational-memory | Idempotent retries, human edits, retention and personalized briefs |
| infra/production-platform | Mumbai zone loss, recovery drills and signed clients |
| perf/capacity-certification | 100 simulated meetings with 15 connected users each, 4-hour soak and controlled overload |
| chore/production-readiness | Legacy removal, rollback and staged live admission |

## Verification baseline

Use the verify skill in this repository. The reference main revision is f8d9ea6. The Clef adapter on f995210 is evaluated separately. Service probes mock external inference. Costs in the outage probe use deterministic fixture tokens. No production cost or latency estimate follows from those values.

The 15 synthetic examples in scripts/verification/fixtures.json are scoring controls. Rows contain language, expected category, context and current speech. Use the zero-based row index as the trace ID. Supply speechEndMs and each alert's renderedMs from the same clock, plus category, recipient and all provider charges in USD including retries. Missing renders count against recall. Duplicate renders count against precision.

Before release, collect independently labeled held-out conversations by client. Require 100 positive opportunities per category and language and 30 negative hours per language. Certify English, Hindi and Hinglish separately at 95% precision, 90% timely recall, fewer than one false alert per hour and zero wrong recipients. Measure speech end to intended render at p50 ≤800 ms and p95 ≤1500 ms. Cap live admission at the last verified cohort of 5, 10, 25, 50 or 100. Native capture, real spend, provider latency and full-system capacity are unverified.
