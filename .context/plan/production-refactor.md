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

## Runtime ownership and recovery

The database owns each runtime and its generation. Control authenticates the caller and checks host membership before requesting a claim. A scheduled meeting can start once. A replacement may take over a live or draining meeting only after its 15-second lease expires. Renew every five seconds and stop accepting work before expiry if renewal fails. Read the checkpoint on every takeover. Resume each channel at its next durable sample, preserving the previous owner's object references.

Record immutable segments or explicit gaps in order. A drain records the end time and schedules cleanup five minutes before the three-hour deadline. Sealing checks both channel lengths and commits their processing jobs in the same transaction. A failed seal retains the cleanup job. Parent deletion waits for the purge to finish. The dispatcher must load organization identity from the meeting's client and use the meeting, revision and stage as its idempotency key.

This schema is additive. Existing routes keep their current behavior until the live runtime cutover. Roll back the application by leaving the new tables in place. Do not enable admission to the new runtime until its outbox consumer, recovery loop and deletion monitor are live.

## Audio transport verification

The native mixer assigns each 512-sample frame a per-channel sequence before queue admission. The desktop retains about 30 seconds of dual-channel audio for replay. The server ignores repeated frames and records missing ranges in samples. The transitional streamer sends no durable acknowledgements. Only enable acknowledgements when the live owner uses the segment writer and the batch reader consumes that manifest. Roll back the desktop and realtime together if the protocol needs to revert.

The accelerated timeline test processes 900,000 frames across two channels. It checks cursor arithmetic and duplicate handling. It does not measure elapsed-time stability. The disposable storage test verifies object readback, gap persistence and rejection of a stale writer.

Before live admission, record the OS version, devices, channel samples, gaps and visible errors for each row. CI compilation and unit tests cover only part of this matrix.

| Platform | System audio source | Physical acceptance |
| --- | --- | --- |
| Windows | WASAPI loopback | Pending |
| Linux | PulseAudio or PipeWire monitor | Pending |
| macOS | ScreenCaptureKit | Pending |

On each platform use consented test audio on speakers and a headset. Verify isolated microphone and system tones, deny then grant permissions, unplug and switch devices, sleep and resume, interrupt the network for 5 and 45 seconds, then stop during replay. Compare both channel timelines to the known inputs. Require every missing range to be reported, no duplicate samples, a visible error on unavailable capture and no capture continuing after stop.

## Live runtime cutover

Before cutover, stop admission and drain the previous workers. Require zero waiting, delayed, active or failed legacy transcription and cleanup jobs, and verify prior audio prefixes are empty. Keep the legacy consumer running until this is true. Deploy the runtime session migration first. Update Control, Realtime, the desktop and workers together on an idle prelaunch stack. The standalone meeting-mode container has been removed. Realtime now needs the database, speech and inference configuration. Route WebSocket upgrades consistently by sessionId across the full replica set. Keep tickets out of access logs and telemetry. A replica without the owner rejects participant connections. The host may reclaim an expired lease after 15 seconds. Multi-replica routing and zone loss require the platform drill before promotion.

Control issues a user and role specific socket ticket and reserves the meeting after checking host eligibility. The host connection acquires the recording lease. The waiting room has the session lifetime of four hours. Established owners allow a 30-second interruption. A five-second recovery scan retries abandoned drains. Local STT and VAD delivery replace the standalone subscriber. The owner waits for the last speech delivery, ledger snapshot and recording flush before sealing. The worker reads both channels in bounded batches and retains each successful channel result for retry. The dispatcher pairs the channel stages in one job and independently schedules cleanup. The deletion worker verifies the prefix is empty before recording completion.

Run scripts/verification/services.sh to test the real local WebSocket with the provider adapter stubbed, database, queue and object storage. Roll back only on an idle stack after checking for unsealed recordings and pending deletion jobs. Retain the new worker until all cleanup jobs finish. No old desktop protocol is supported.


Commitments are copied from the live ledger into the sealed PostgreSQL manifest. The summary worker reads this durable copy after audio deletion. A delayed owner that recovers past the processing cutoff records a failed runtime without submitting unusable transcription jobs. Each batch checks the cutoff before requesting more audio. Cleanup always takes precedence at the deadline.

## Transcript engine

The owner writes each merged turn to PostgreSQL before notifying the pipeline and desktop. Turn IDs include the ownership generation. Corrections append revisions to the same ID. The worker reads the most recent revision per turn for speaker reconciliation and uses batch speech for final text. The runtime receives VAD events locally. Deploy the paired worker and realtime builds together on an idle stack. Roll back both together before starting more meetings.

Streaming and batch use multilingual recognition. Speaker changes split a provider final at word boundaries. Map provider offsets to recorded samples on every socket, including gaps. Echo removal requires overlapping speech on opposite channels with matching words. Topic work may be skipped when the queue is full or a meeting closes. Measure the added database write on the render path under load. Run labeled multilingual and physical capture trials before approving release.

## Live decisions

Default to compact evidence-backed decisions with extraction in parallel. The comparison path is restricted to explicit offline fixtures. Identity-dependent alerts need known speakers. The runtime refuses to widen a missing personal recipient to the whole meeting. Keep blocking policies even when they exceed the optional evidence limit. Slow embeddings can degrade retrieval and leave commitments with text only. Validate the 150 ms retrieval wait, queue size of 16 and three-second drain against held-out trials and load.

Each owner reports cumulative inference spend atomically to Redis. A later write or close repairs missed updates while the owner is alive. Usage can be incomplete if the owner dies while Redis is unavailable. Keep billing reconciliation separate from runtime spend gates. Roll back with the previous paired build on an idle environment. Do not promote until the accuracy, delivery and cost gates pass.

## Organizational memory

Apply the additive commitment status migration before deploying control or workers. The initial summary stores revision drafts and fills empty record categories. Manual regeneration creates a new summary revision and preserves authoritative records. A generated summary is replaced only if the old one still matches the previous draft. Search indexing completes in a separate database stage within the same job. An indexing retry reuses the draft. Provider calls that fail before the draft commits can run again.

A silent transcript finishes as partial. The outbox retains unfinished summary work independently of the audio deadline. Briefs cache shared prose against a fingerprint and project task ownership per authorized participant. A changed fingerprint invalidates the prose. Roll back on an idle stack with no pending jobs and retain the additive column and draft records.

## Regional platform

Target a private regional cluster with schedulable capacity in Mumbai zones asia-south1-a, b and c. Reserve enough compute and connection pool capacity for one zone to fail. CPU and memory requests are starting values pending load trials. Provide regional PostgreSQL with pgvector, automated backups and point-in-time recovery, persistent replicated Redis with no eviction, and encrypted regional object storage with versioning disabled for temporary audio. Require private connectivity, scoped identities, TLS, firewall controls and a deletion alarm independent of the worker. Verify provider regions and quotas before admission.

Provide a namespace with a ghcr pull secret and separate larity-control, larity-realtime and larity-workers environment secrets matching the services. Give only larity-migration the schema owner DATABASE_URL. Set REALTIME_WS_URL to the public WSS root and match the release URLs. Expose only control port 3000 and edge port 8080 through a TLS gateway supporting four-hour upgrades. Disable query logging at every hop. Keep owner admin routes private. Route health checks to /health.

1. Disable admission outside the cluster. Wait for live and draining meetings and in-flight work to finish. Capture a database restore point and the previous manifests, secrets versions and image digests.
2. Export CONTROL_DIGEST, REALTIME_DIGEST and WORKERS_DIGEST as sha256 values from the same scanned Images build. Set KUBE_CONTEXT and NAMESPACE explicitly. Render the migration with bun infra/platform.js migrate. Review and apply that Job to the intended namespace and wait for Complete before continuing. Stop on failure.
3. Set DATABASE_URL for read-only psql access to the same database. Run bash infra/rollout.sh. It checks for idle meetings before each slot and waits for readiness before proceeding. Keep admission disabled through the checks. For rollback run the same script with the previous digests and matching routing config and secrets. Retain additive schema changes. Never delete an owner service during an update.
4. In staging lose one zone during a meeting. Check reconnection, generation fencing, acknowledged audio, gaps, recipient isolation and purge deadlines. Fail over each managed store. Restore a backup into an isolated network with outbound delivery and inference disabled. Compare meeting data and reviewed records, reconcile pending stages against actual object retention and record recovery time and lost writes. Rehearse rollback before opening admission.

Linux Docker CI tests proxy routing and a disposable PostgreSQL dump and restore. It cannot certify a regional outage or managed backups. This branch creates no cloud resources.

### Desktop signing

Use protected version tags matching the desktop version. Store a base64 PFX and its password in WINDOWS_PFX and WINDOWS_PFX_PASSWORD. Provide the Developer ID certificate and notarization secrets named in release.yml. Set RELEASE_GPG_PRIVATE_KEY to a dedicated non-interactive armored signing key and RELEASE_GPG_FINGERPRINT to its uppercase public fingerprint as a repository variable. Publish the public key independently. Verify sha256sums.txt.asc with that trusted key before checking downloaded files. The Nix derivation ships as a release asset. Update the tracked copy through a reviewed PR.

Verify real installations, OS permissions and capture on clean machines before distributing a release. The local signing drill uses a disposable key. No platform signing credentials were available for the rehearsal.

## Capacity drill

Run `bash scripts/verification/services.sh capacity` on an idle Linux Docker host with a file descriptor limit above 4,096. The default workload has 100 meetings and 15 sockets per meeting for 32 seconds. For the wall-clock soak use `MEETINGS=100 SECONDS_TO_RUN=14400 bash scripts/verification/services.sh capacity`. Budget at least 140 GiB free on the Docker storage volume for raw PCM, objects and database overhead. The script estimates free space before recording and removes its own fixture stack on exit. CI runs a five-meeting smoke workload.

The harness issues real socket tickets in a disposable database and Redis, then uses a single realtime owner process with MAX_CONNECTIONS set to the requested meeting count. It exercises the HTTP upgrade, both 16 kHz PCM streams, local voice activity delivery, Redis alert fan-out, durable acknowledgements, concurrent sealing, stored tail samples, overload rejection and readmission. Every room sends synchronized activity bursts every 64 frames. The first burst also targets each user privately. A successful run must match every sequence, routing and sample count, stay inside the desktop replay and three-second drain limits and reject one extra host with HTTP 503. The harness checks that the same grant succeeds once capacity returns. It prints one JSON result. Retain the result, commit, machine limits and duration together.

The timing histogram covers publication through receipt by an in-process WebSocket client. Its local regression budget is p95 at most 800 ms and generator lag under 1.5 seconds. A long generator stall invalidates the test even if subsequent frames catch up. RSS is sampled for the combined generator and server. The harness bypasses real speech, inference, desktop rendering, Control requests and downstream workers. A passing run cannot set the live meeting cap. Require separate regional, provider, worker-backlog, native render and cost trials.

No current worker reads the old Redis voice activity list. Realtime now sends those signals only to the local meeting runtime. The original Redis history is allowed to expire. Profile live speaker attribution and memory on the regional soak.

## Admission and rollback

The admission migration starts closed. Give Control SELECT access to meeting_admission. Reserve UPDATE for the deployment operator. The shared row counts active reservations and draining meetings across all organizations. Transaction locking serializes admission with pause and cohort changes. A full, closed or mismatched release returns HTTP 503 on new starts. Reconnect and drain remain available. Existing waiting rooms count until recovered or closed.

The regional manifests set LARITY_RELEASE from the three backend image digests and proxy configuration. A deployment outside these manifests must set the same identifier on every Control replica and apply the same gate. A successful build or tag promotion alone does not open a release. Development setup seeds a five-meeting local row only on a loopback development database. Existing local environments can set LARITY_RELEASE=local in .env and run bun scripts/local-admission.js after updating the schema. Production rejects local identifiers.

### Evidence and operation

1. Export the three exact image digests and run `bun infra/admission.js id`. Match the output to Control. Run controlled trials in a separate restricted staging environment. Do not open production to collect initial proof.
2. Collect the held-out accuracy and physical checks above, the four-hour soak, real concurrent cohort results, full billing, storage deadlines, uptime and regional drills. Account for retries and failed calls in USD per meeting hour. Use the fields in scripts/verification/readiness-fixture.js as the report format. The file contains synthetic unit test values only. Include measured concurrent users, sustained seconds at full cohort size, aggregate meeting hours, real desktop render percentiles and timely counts by category. Count one correct alert per opportunity. Count duplicates against precision and missed renders against recall. Check timely recall separately for each category in each language. Attach the signed client versions and relevant runtime configuration to the evidence.
3. Keep the evidence archive private. Exclude recordings, tickets and personal identifiers. Put its lowercase SHA-256 in artifactSha256 and the release identifier in release. An independent reviewer verifies the measurements, scope and deployment settings and signs the exact JSON report with a detached OpenPGP signature at report.json.sig. The command verifies that attestation and the archive digest. It cannot independently establish the truth of reported measurements.
4. Set ADMISSION_APPROVER_KEYRING to the absolute path of a trusted keyring containing only approved public keys. Set APPROVED_USD_PER_MEETING_HOUR and APPROVED_COHORT_SECONDS from an independently approved budget and sustained trial duration. Do not derive those limits from the submitted measurements.
5. Run `bun infra/admission.js report.json evidence.tar > admission.sql`. Inspect the SQL and target database before using the privileged operator connection with `psql -X -v ON_ERROR_STOP=1 -f admission.sql`. Record the report digest, release, operator, date and resulting capacity. The SQL requires successive approvals at 5, 10, 25, 50 and 100. Check real delivery, storage lag, billing, edits, provider failures and remaining quota at each level before advancing.
6. On a breach, use `bun infra/admission.js pause > pause.sql` and apply it with the same operator connection. Confirm zero capacity. Keep existing owners, recovery and cleanup running. Drain, revert on idle infrastructure and repeat admission from five after verification. If reverting to a pre-gate version, keep new starts blocked at the gateway. A restored database may contain an old open row. Pause it before networking is restored.

The realtime service always uses the live analyzer. Legacy comparison code remains accessible only through an explicit offline engine dependency for tests. Changing the old environment value cannot change production reasoning.

### Outstanding release evidence

No production traffic is certified by these changes. The signed trial archives, approved cost and duration limits, real cohort results, blinded language scores, physical device checks, signed desktop builds, regional failover and full-system soak must come from the deployment environment. Keep capacity at zero until that evidence exists.

### Running the recording soak on compressed storage

The default free-space check assumes uncompressed PCM. For a local Docker filesystem with transparent compression, first run a three-minute calibration with the same 100 meetings and inspect physical disk usage during the run. Check that the projected growth over four hours leaves more than 16 GiB free with ample room for metadata and other activity. Only then use the monitored fixture mode on an isolated stack.

```sh
SECONDS_TO_RUN=180 bash scripts/verification/services.sh capacity
COMPRESSED_FIXTURE=1 SECONDS_TO_RUN=14400 bash scripts/verification/services.sh capacity
```

This option relies on filesystem compression of repetitive synthetic bytes. The recorder still sends and commits every PCM frame. Never use the measured compression ratio for real audio storage planning. The guard checks Docker free space every 15 seconds and aborts on a failed probe or insufficient space. Five-minute progress records show wall time, frame and delivery counts, scheduler delay and memory. Require a successful exit with a final result covering 90 million audio frames and 92,160,000,000 logical audio bytes. Keep the output free of tickets and recordings. The fixture stack is disposable.

On 2026-12-16 the local transport and recording drill completed 14,400 seconds on Linux with Bun 1.3.14 and transparent Btrfs compression. All 47 five-minute checkpoints reported zero failures. The final record in .audit/capacity-loopback.jsonl covers all 100 sealed meetings and both channels. SQL segment lengths accounted for 92,160,000,000 logical PCM bytes. The drill read the last object from each channel of the first and last meetings. It did not read back every object. Docker removed the fixture stack after completion. Live model and regional performance remain unverified.
