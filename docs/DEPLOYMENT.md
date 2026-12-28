# Larity on one Google Compute Engine VM

**Budget profile for a controlled pilot in Mumbai.** Start with an on-demand `e2-standard-2` running all backend services on 2 vCPUs and 8 GiB RAM. Budget **$77.84/month before traffic and taxes** against a **$100/month hosting ceiling**. Speech, reasoning, embeddings and other paid APIs need a separate usage budget.

**Capacity is unverified.** Begin with five simultaneous test meetings. Measure 10, 25, 50 and finally 100. Treat 20–30 as a planning hypothesis and 40–50 as an optimization goal. Never sell or admit capacity based on those estimates.

**Deployment status.** The current Compose stack requires an S3-compatible store. Provisioning an audio disk alone will leave recording unavailable. The private storage service below still needs packaging and verification. A single VM also cannot supply the regional failover evidence required by [production admission](../infra/admission.js). Keep public admission closed until the release requirements are met. Do not use a fixture release or edit admission records to bypass them.

## Monthly budget

The estimates use 730 hours, Linux, on-demand USD prices in `asia-south1` and one in-use external IPv4 address. Recheck the **Mumbai** selector and the actual billing account before provisioning. Google’s pricing tables may initially show a different region.

| Resource | Calculation | Monthly USD |
| --- | --- | ---: |
| [E2 standard VM](https://cloud.google.com/poc/compute/vm-instance-pricing) | 2 vCPUs, 8 GiB at $0.08048436/hour | 58.75 |
| [Balanced persistent boot disk](https://cloud.google.com/compute/disks-image-pricing) | 60 GiB × $0.12 for OS, images, PostgreSQL and Redis | 7.20 |
| [Standard persistent audio disk](https://cloud.google.com/compute/disks-image-pricing) | 150 GiB × $0.048 for temporary objects | 7.20 |
| [Public IPv4](https://cloud.google.com/vpc/network-pricing) | 730 hours × $0.005 | 3.65 |
| [Standard snapshots](https://cloud.google.com/compute/disks-image-pricing) | Assume 20 GiB of billed snapshot storage at $0.052 | 1.04 |
| **Estimated subtotal** | | **77.84** |
| **Room for variable charges** | Traffic, extra backup storage, logs and billing variance | **22.16** |

The same disk, IP and snapshot assumptions put a 2-vCPU, 10-GiB custom E2 at about $86/month. Extra memory helps only if RAM is the measured constraint. A 4-vCPU, 4-GiB `e2-highcpu-4` already exceeds $105 with these costs. Avoid Spot for live sessions. No GPU or separate inference VM is budgeted.

### Forecast traffic before admitting more rooms

One meeting-hour means one room running for one hour. Ten rooms lasting six minutes each also count as one meeting-hour. The [four-hour transport run](../.audit/alerts/transport-four-hours.json) handled 92.16 GB of logical PCM for 400 meeting-hours. Two continuous 16 kHz, 16-bit mono channels produce 230.4 MB per meeting-hour, about **0.215 GiB**. At 100 rooms that is 51.2 Mbit/s inbound and roughly the same outbound to transcription before overhead.

With [Standard Tier internet transfer](https://cloud.google.com/vpc/network-pricing) in Mumbai, assume the first 200 GiB/month is available across the billing account and $0.11/GiB thereafter in the next band. Verify the external address actually uses Standard Tier. Other resources can consume the allowance.

| Aggregate meeting-hours/month | Raw outbound audio, rounded | Audio-only egress estimate | Hosting including audio egress |
| ---: | ---: | ---: | ---: |
| 500 | 107 GiB | $0.00 | $77.84 |
| 1,000 | 215 GiB | $1.65 | $79.49 |
| 1,300 | 279 GiB | $8.69 | $86.53 |
| 2,000 | 429 GiB | $25.19 | $103.03 |

The table uses rounded GiB. Add retranscription uploads, retries, client messages, model calls, protocol overhead and other outbound traffic. One full second pass over both channels can roughly double audio egress. Measure actual billed bytes per meeting-hour. With $22.16 available, the theoretical ceiling is about **401 GiB of total eligible egress** before other charges. Set billing alerts at $70, $85 and $95. Alerts do not stop spending. Project month-end cost daily and pause new bookings before exceeding the cap.

## Provision and deploy

1. **Create the VM.** In Compute Engine choose Mumbai, an available zone such as `asia-south1-a`, E2 standard 2, regular provisioning, Ubuntu 24.04 LTS x86-64 and the two disks above. Use a single Standard Tier regional external IPv4 address. Keep PostgreSQL and Redis on the balanced disk. Keep audio on a separate encrypted disk. Exclude temporary audio from snapshots and database backups.
2. **Prepare private recording storage.** Mount the audio disk persistently by filesystem UUID. Make startup fail if the mount is missing, so recordings cannot fill the boot disk. Run a pinned S3-compatible server on the private Compose network with its data directory bound to this mount. The [development fixture](../docker/rustfs.yml) illustrates the API only. Replace development credentials, floating images and public port bindings. Create a dedicated bucket with versioning off. Test put, list, read and delete using the application identity, restart the store and verify persistence. A raw directory cannot satisfy the [storage client](../packages/infra/s3/index.ts). Confirm deletion within the three-hour retention deadline even after a worker crash.
3. **Set up routing.** Use one reverse proxy for TLS. Route the API hostname to `control:3000` and the WebSocket hostname to `realtime:9001`. Support four-hour upgrades. Restrict operator access, keep worker health, storage, database and Redis ports private, and exclude ticket-bearing query strings from logs. Keep the frontend origin and desktop endpoints consistent with the public hostnames.
4. **Prepare the release.** Use [Dokploy Compose](../docker-compose.dokploy.yml) for the five backend services. Pin `CONTROL_TAG`, `REALTIME_TAG` and `WORKERS_TAG` to a tested release from the [image workflow](../.github/workflows/images.yml). Record the resolved image digests, release identifier and previous working versions. Live analysis runs inside realtime. The proxy, web frontend, private audio store and proposed MiniLM service are outside this Compose file. Account for them separately on the same VM. The [older Dokploy notes](../.context/deployment_guide.md) cover existing domains and volumes.
5. **Configure secrets** using the checklist below. Verify the rendered service names, persistent volume names and disk mounts before deploying. Never paste the rendered secrets into a ticket or log.
6. **Start with admission closed.** Confirm PostgreSQL with pgvector, Redis persistence and private storage are healthy. Take a recoverable database backup before an upgrade. Start control and inspect [startup migrations](../apps/control/Dockerfile) before starting realtime and workers. Check internal `GET /health` on ports 3000, 9001 and 8080. Verify the public API, TLS, authenticated WebSocket connection and rejection of invalid tickets.
7. **Exercise an isolated test meeting.** Verify both audio channels, speaker names, a deliberate correction, grouped alerts, recipient visibility, delivery receipts, reconnect, recording replay, summary, search and deletion. Check disk use before and after cleanup. Record the release, resource peaks, failures and cost. A healthy endpoint alone cannot validate the meeting path.

### Configuration checklist

Use [the environment example](../.env.example) as a list of names. Supply fresh credentials through deployment secrets. The example is incomplete for this profile.

| Area | Check |
| --- | --- |
| Runtime | Set `NODE_ENV=production`, the approved `LARITY_RELEASE`, `REALTIME_WS_URL`, trusted frontend origins, auth secrets, enabled OAuth credentials and `ADMIN_API_KEY`. |
| Data | Match `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` and `REDIS_PASSWORD` to `DATABASE_URL` and `REDIS_URL`. Use private service hosts `postgres` and `redis`. Keep queue data persistent and avoid eviction. |
| Recording | Set `S3_ENDPOINT`, `S3_REGION`, `S3_AUDIO_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` for the private store. Test path-style access from both realtime and workers. |
| Speech and alerts | Supply `DEEPGRAM_API_KEY` and `META_API_KEY`. For the grouped English candidate, explicitly reproduce [the release settings](../infra/alert-settings.js) across services. Compose does not inject these automatically. They include `LIVE_ALERT_MODE=grouped`, `LIVE_AI_PROVIDER=meta`, `DEEPGRAM_STREAM_LANGUAGE=en`, `SPECULATIVE_ENABLED=false` and an empty `LIVE_TIER2_PROVIDER`. |
| Remaining AI | Keep `GEMINI_API_KEY`. [Startup validation](../packages/meeting-mode/src/env.ts), live embeddings, summaries, briefs and archive search still depend on Gemini. Installing MiniLM alone does not change these call sites. |

## Fit the workload into 8 GiB

These are initial planning allowances. Measure actual resident memory and adjust. Reserve memory for the host and disk cache. Do not assign the full machine to containers.

| Workload | MiB |
| --- | ---: |
| Realtime including meeting analysis | 1,536 |
| PostgreSQL and pgvector | 2,048 |
| Background workers | 1,024 |
| Control API | 512 |
| Redis | 512 |
| Shared MiniLM pilot | 512 |
| Web and reverse proxy | 640 |
| Private audio store | 512 |
| OS, deployment tooling and headroom | 896 |
| **Total** | **8,192** |

Use one realtime process initially. Keep background work bounded and defer builds to CI. If the host, storage service or database cannot sustain this budget, lower admission and identify the bottleneck before resizing. Both disks and the VM are a single failure domain for service availability.

## Optimization plan

Apply one change per comparison. Repeat the same meeting mix and reject any improvement that degrades alert accuracy, recipient isolation, speaker identity, recording durability or retention. The following work is proposed unless described as existing behavior.

| Order | Change | Evidence to collect |
| --- | --- | --- |
| 1 | Limit expensive background tasks across queues. The [worker default](../apps/workers/src/runtime/worker.ts) allows five concurrent jobs per [registered queue](../apps/workers/src/runtime/registry.ts). Start with one heavy job across transcription, summaries, personas and briefs during live traffic. Keep cleanup independent and prioritize recordings approaching expiry. | End several meetings together. Compare live p95, oldest job age, memory and completion before purge. |
| 2 | Bound database pools across processes. Batch noncritical writes and cache unchanged meeting settings with invalidation. Preserve durable turns, ownership and permission checks. [Archive indexing](../apps/workers/src/jobs/summary/persist-transcript.ts) already batches inserts and caches repeated text. | Compare pool waits, write latency, lock time and recovery after restart. |
| 3 | Reduce repeated Muse context. Retrieve relevant prior commitments and changed guardrails. Evaluate combined reasoning and classification against the existing path. | Measure actual requests, tokens, retries, critical recall, corrections and false alerts per hour on the same English holdout. |
| 4 | Evaluate reuse of complete live transcripts. Reprocess gaps, uncertain speech and ambiguous speakers. Keep [full transcription](../apps/workers/src/jobs/transcribe/audio-source.ts) available when coverage is uncertain. | Compare transcript errors, naming, diarization, egress, worker time and billed minutes. |
| 5 | Profile audio copies, buffering and disk writes. Test compression or silence handling only if both channel clocks, interruption boundaries, replay and correction accuracy survive. | Measure CPU, bytes per hour, audio gaps and speech-to-display p95. |
| 6 | Pilot one private INT8 MiniLM instance shared by live and archive callers. Deduplicate exact text within a meeting and model version. Prioritize live retrieval. | Compare retrieval quality, topic splits and merges, CPU, queue wait and downstream alert quality. |

### MiniLM migration gate

On a Ryzen 7 5800H, the local INT8 pilot used about 4.7 ms of thread CPU per request. At an estimated 13.9 average and 28.3 busy-minute lookups per second for 100 rooms, that implies about **3.3% and 6.7% of two CPUs**. This excludes RPC, storage and archive jobs. Repeat on E2. Embeddings run asynchronously, so faster inference does not translate directly into equal speech-to-alert savings.

On 20 synthetic English corrections, MiniLM and Gemini each retrieved the correct statement first 17 times and within three results 20 times. At the [current 0.65 topic threshold](../packages/meeting-mode/src/topic/manager.ts), only 3 MiniLM pairs and 20 Gemini pairs cleared the cutoff. Recalibrate on separate development meetings. Shadow both models, build a versioned 384-dimensional index alongside the existing 768-dimensional vectors, backfill permitted text and switch reads and writes together between meetings. Keep the old index for rollback. Require independent English evaluation before cutover.

### Proposed overload policy

Use sustained host CPU over a rolling minute as an initial signal. Escalate earlier for memory pressure, event-loop stalls, rising queue age, disk exhaustion or provider throttling. These thresholds are proposed tuning values. The current Compose file does not enforce them.

| Host CPU | Action |
| --- | --- |
| Below 50% | Run normal work and drain accumulated jobs. |
| 50–70% | Reduce background concurrency. |
| 70–80% | Defer optional summaries, indexing and persona updates. |
| 80–90% | Prioritize live capture, alerts, recording and mandatory cleanup. Recover missed analysis in the background. |
| Above 90% | Pause new admission while preserving active sessions. Resume gradually after recovery and backlog checks. |

## Prove capacity and recover safely

Use a disposable staging environment constrained to **2 vCPUs and 8 GiB total**, including stores and workers. Generate load from another host for the integrated test. Follow [development setup](DEVELOPMENT.md) and [live alert verification](LIVE_ALERT_VERIFICATION.md). Run the following independent diagnostics from the repository root in a test checkout without production credentials.

```bash
MEETINGS=10 SECONDS_TO_RUN=300 bash scripts/verification/services.sh capacity
LIVE_AI_PROVIDER=meta NODE_ENV=test LOG_LEVEL=silent SOAK_COUNT=10 SOAK_SECONDS=300 SOAK_SPEED=1 bun scripts/verification/alerts/soak.js --healthy
```

The first test exercises transport with synthetic audio and stubbed speech. It creates and removes disposable service volumes. The second simulates model decisions. Neither measures the full production system. The [historical transport test](../.audit/alerts/transport-four-hours.json) completed four hours at 100 rooms and 1,500 sockets with zero reported failures. The [engine simulation](../.audit/alerts/simulated-hour-healthy-repeat.json) published all 6,575 scripted critical warnings within two seconds. Neither establishes an E2 capacity limit.

- **Storage preflight.** The [transport harness](../scripts/verification/services.sh) checks the Docker filesystem. Its normal four-hour, 100-room check needs about 133 GiB free there. A separate audio mount does not automatically expand Docker storage. Use a separate test disk with extra headroom. Never estimate real audio storage from compressed test tones.
- **Quota preflight.** The [single-meeting forecast](../.audit/alerts/provider-capacity.json) projects 200 diarized streams, 3,000 Muse calls/min and 6.56 million tokens/min at aligned peak for 100 rooms. Previously observed Muse limits were 3,000 calls and 4 million tokens/min. That requires about 39% lower token volume even before headroom, or more quota. Verify current project limits, including embedding quotas, and approve provider spend before running live load.
- **Integrated test.** Increase from 5 to 10, 25, 50 and 100 rooms only after the previous stage passes. Use 15 sockets per room, two channels, real providers and consented English audio with independent labels. Include continuous speech, similar names, simultaneous risks, late corrections, disconnects, slow providers and synchronized meeting endings. Repeat the highest passing stage for at least an hour. Compare the first and last ten minutes for growing delay or backlog.
- **Record each run.** Capture release, room count, meeting-hours, CPU, RSS, disk and network rates, database waits, worker age, speech-to-visible-alert p50/p95, percentage under two seconds, critical recall, false alerts, speaker errors, recovery time and cost. Stop increasing load on missed critical cases, unauthorized delivery, unreported gaps, overdue cleanup, accumulating queues or failed release thresholds. Enforce the stricter [release checks](../infra/alert-evidence.js) even if the median meets the two-second product goal.
- **Restore and rollback.** Close admission and drain active meetings. Keep cleanup running. Back up PostgreSQL and persistent queue state separately from temporary audio. Test restore in isolation with provider calls and outbound notifications disabled. For a regression, restore the previous compatible image set, settings and index version. Check schema compatibility before rollback. Reconcile pending jobs, recording manifests and purge deadlines, then repeat the smoke test before reopening any approved cohort.
