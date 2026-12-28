# Operations, scale and release

## Keep the tests separate

The [engine simulation](../../../scripts/verification/alerts/soak.js) injects model outcomes and delays. It measures scheduling, queue accounting, publication and browser rendering in a subset of rooms. It has no real speech provider. The [transport test](../../../scripts/verification/capacity.js) operates the socket server, storage, PostgreSQL and Redis with synthetic audio and a transcription stub. It measures authorization, receipts, recording and replay. Neither substitutes for an English audio trial using actual provider quotas, held-out labels and independently observed displays.

## Saturation, latency and accounting

The original workload sends a turn every second, every two or three seconds, or in synchronized bursts. One hour at 100 rooms contains 263,000 turns with 6,575 scripted critical findings. The earlier [healthy baseline](../../../.audit/alerts/simulated-hour-healthy.json) published all 6,575 live with P50/P95 of 1,243/1,569 ms. Eight exceeded two seconds. The [degraded run](../../../.audit/alerts/simulated-hour-burst.json) published 6,570 live, recovered five and counted 6,161 under two seconds, with live P50/P95 of 1,272/2,744 ms. These times start at scripted turn submission and end at server publication. Two rendered rooms are a cross-check on desktop mapping. They cannot establish all-room display performance.

The [isolated healthy repeat](../../../.audit/alerts/simulated-hour-healthy-repeat.json) on Bun 1.3.14 published all 6,575 scripted risks in under two seconds. Publication P50/P95 was 1,149/1,464 ms. The [100 individual rooms](../../../.audit/alerts/simulated-hour-healthy-repeat-rooms.csv) reconciled every turn, including 6,036 analyzed later. The peak backlog was six and draining took 524 ms. First and last ten-minute P95 stayed close at 1,462 and 1,464 ms. The two sampled desktop rooms displayed 135/135 under two seconds with P50/P95 of 1,156/1,486 ms. The overload stage published 165/165. The runtime, measurement overhead and local contention changed since the previous trial.

The [isolated degraded repeat](../../../.audit/alerts/simulated-hour-burst-repeat.json) used the same engine with scripted slow responses, 6,840 provider errors and 1,918 rate-limit events. Across [100 rooms](../../../.audit/alerts/simulated-hour-burst-repeat-rooms.csv), 6,570 scripted critical warnings published live and five recovered. Publication P50/P95 was 1,182/2,622 ms. Of all 6,575 expected warnings, 6,179 (93.98%) published under two seconds. The 13,954 delayed analyses, ten-item peak backlog and 2,005 ms drain left no missing or unresolved turns. The sample of 135 displays had P50/P95 of 1,170/1,507 ms, with 133 under two seconds. The two-room sample underrepresents the slow tail. First and last ten-minute publication P95 were 2,616 and 2,452 ms. All 165 overload warnings published live.

Compare the denominator as well as the percentiles. Recovering or dropping slow jobs can artificially improve the live tail. A live miss stays a live miss. Count it again under eventual outcomes so it cannot disappear. Queue age, deferred totals, a per-room breakdown and the first and last ten minutes belong beside aggregate latency. Include the overloaded stage above 100 rooms and verify recovery before trusting the target stage.

[Profiling the sample collection](../../../.audit/alerts/queue-instrumentation.json) identified expensive memory probes on the hot path. Measure heap at stage boundaries and use lightweight samples during load. Attribute retained test observations separately from application state. A flat or growing process RSS on its own cannot establish that the room leaked memory.

## Recording pressure and authorization

The [paired transport trials](../../../.audit/alerts/transport-trials.json) tested pacing storage uploads and spreading the first segment boundary. With paced uploads, the later five aligned and five spread trials all passed. The median of per-run P95 upload waits fell from 798.5 to 511.1 ms, recording waits from 249.3 to 89.3 ms, and personal socket P95 from 211 to 202 ms. These short runs do not establish reliability over four hours.

The two [interrupted attempts](../../../.audit/alerts/transport-interruptions.json) illustrate distinct failure modes. In the first, cumulative receipts matched 971 complete rounds before 200 delivery groups failed at roughly 33:09. A background roster sweep was unavailable. Current alert lookups had no timeouts. A simulated delayed sweep reproduced the same failures. The earlier trace did not measure background queries separately, so the source of the delay remains uncertain.

The second attempt recorded a 1,120 ms worker pause and an alert lookup timeout. The new probe measures event-loop stalls independently of waiting for acknowledgments. Record renewal and background membership times separately. A fresh grant may clear only the same failed sweep that preceded the lookup. Membership changes, replacement sockets and lost subscriptions still block delivery until independently cleared. Keep the 500 ms authorization deadline and fail the transport gate on any unavailable sweep.

The isolated [four-hour run](../../../.audit/alerts/transport-four-hours.json) on `b9258b12` used the project's pinned Bun 1.3.14. All 47 five-minute checkpoints and the final reconciliation passed. Across 1,500 sockets in 100 rooms, 704,600 personal and 10,548,000 shared deliveries produced 11,252,600 receipts. The single deliberately withheld acknowledgment caused one retry. There were zero delivery failures, withheld alerts or unavailable membership sweeps. Personal publication to socket arrival measured 70 ms at P50 and 96 ms at P95. The peak audio scheduling delay was 431 ms.

The test verified 90 million audio frames. After sealing it read back 92.16 GB from 703,252 objects in 527.949 seconds. The Docker filesystem's low-water mark was 30.28 GiB free, a maximum observed drop of 5.25 GiB with compressed synthetic tones. The test removed its containers and volumes. Neither that disk delta nor the socket timings establish cost or end-to-end latency for customer calls. Several variables changed since the failed runs, including the runtime and competing workloads. No single change gets credit for the difference.

The [transport validator](../../../scripts/verification/transport-evidence.js) reconstructs the number of audio frames, bytes, paired segment bounds, VAD edges and every expected shared and personal acknowledgment. It rejects additional timeouts or retries. Reading the sealed recording back checks the bytes, channel, sequence and meeting ID. It does not measure how clearly a human was understood.

## Cost and provider capacity

The [cost reconciliation](../../../.audit/alerts/test-spend.json) includes 46 recorded two-channel speech replays. Streaming cost was estimated at $4.0563, decisions at $0.2853 and classifiers at $0.6249. Separate text, endpoint and batch experiments bring the known estimate to $5.6858, or about $5.7825 if batch diarization incurs an additional charge. The public meeting is already included. Missing usage receipts, retries without counters, synthesis, embeddings, price adjustments and infrastructure remain unknown. There is no verified invoice total.

On the paired complex clips, estimated known cost fell from $1.0741 to $0.9609 per meeting-hour. The English speech rate supplied the saving. Combined model cost increased. The public replay at `16f24ac2` was about $0.4082 for the test or $1.0053 per hour. The repeat at `b0c11478` cost an estimated $0.4043, about $0.9957 per hour. Seventeen classifier requests and one decision lacked usage receipts in that replay. Workload composition matters when forecasting. Use the [Deepgram pricing page](https://deepgram.com/pricing) and [Meta pricing page](https://dev.meta.ai/docs/pricing-rate-limits) to refresh the assumptions at the next run.

[Capacity planning](../../../.audit/alerts/provider-capacity.json) scales the observed meeting to about 1,556 model requests/minute, 3.26 million observed tokens/minute and 49,995 embedding lookups/hour at 100 rooms. The aligned estimate requires 8.259 million reserved tokens/minute against 4 million reported by the project's Meta headers. Two diarized channels per room require 200 streams. The [Deepgram planning default](https://developers.deepgram.com/reference/api-rate-limits) used here was 50 concurrent diarized streams. The actual account limit has not been confirmed. The embedding service returned a daily project limit of 1,000. Running all providers at 100 rooms requires confirmed capacity first. No hard cost ceiling was chosen.

## Native dependencies

The lockfiles at `43c3498f` update [cookie to 0.18.3](https://github.com/advisories/GHSA-8wcq-xq25-7fhm) in both native apps. The desktop build also updates [rustls to 0.23.46](https://github.com/advisories/GHSA-c8m5-c952-6cm4) and its required rustls-webpki dependency to 0.103.17. These versions cover six of the eight dependency alerts reported on the default branch at the time of review. The default branch retains its own lockfiles until merge. Both application builds passed locked Clippy and formatting. Desktop ran 22 native tests. The mock native suite contained no tests.

The [GLib advisory](https://github.com/advisories/GHSA-wrw7-89jp-8q8g) remains open in both native dependency trees. Both resolve GLib 0.18.5. Cargo rejected 0.20.0 in isolated dry runs because [WebKit2GTK 2.0.2](https://docs.rs/crate/webkit2gtk/2.0.2) and GTK 0.18.2 require the 0.18 series. A direct extra dependency would leave the original transitive version in place. Assess a supported toolkit migration or an upstream backport before Linux release. Verify both locked dependency trees again and repeat native capture and playback on the affected platforms.

## Release decision and rollback

Keep `LIVE_ALERT_MODE=baseline` until the [release evidence](../../../infra/alert-evidence.js) and [admission checks](../../../infra/admission.js) pass at the release revision. Shadow mode suppresses output and is restricted to nonproduction. A production rollout needs the receipt-capable client, matching server images, quota checks, independent signatures and a tested rollback. Follow the [runbook](../../LIVE_ALERT_VERIFICATION.md#release-and-rollback) for the admission pause, drain, verification, previous image and secret versions. The disposable service exercise rehearses these state transitions. It does not authorize a live pilot.

```sh
bun test scripts/verification/alerts scripts/verification/capacity-checks.test.js
bash scripts/verification/services.sh
export LIVE_AI_PROVIDER=meta LOG_LEVEL=silent NODE_ENV=test
SOAK_COUNT=100 SOAK_SECONDS=3600 SOAK_SPEED=1 bun scripts/verification/alerts/soak.js --render --healthy
SOAK_COUNT=100 SOAK_SECONDS=3600 SOAK_SPEED=1 bun scripts/verification/alerts/soak.js --render
MEETINGS=100 SECONDS_TO_RUN=14400 DROP_FIRST_ALERT_ACK=1 bash scripts/verification/services.sh capacity
```

Use the repository's pinned Bun and a disposable local Docker environment. Run each timed workload alone. A four-hour test produces 92.16 GB of logical PCM. The default capacity command checks the uncompressed budget. `COMPRESSED_FIXTURE=1` is restricted to previously calibrated compressible test tones with an active disk monitor and a 16 GiB minimum. Measure real storage separately before sizing production.
