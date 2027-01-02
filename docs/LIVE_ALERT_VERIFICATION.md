# Live alert verification

The [architecture and release review](reviews/live-alerts/README.md) compares the engine, real speech and capacity measurements. Keep grouped mode gated. The current measurements do not meet production admission criteria.

## Changing alert mode safely

Pause admission and drain live and post-meeting work on the existing build first. Apply the migrations through `20261230064500_grouped_release_profile` before changing any service. Older binaries ignore the guard. The first lease stores the server's contract in `meeting_runtimes.alertContract`. A grouped v2 server refuses to take over unpinned live sessions. Imported recordings without a contract use their existing manifest on that server.

A different mode cannot take over a pinned recording. Recovery filters by contract before selecting the oldest 20 records. A mismatched summary worker fails the job before reviewing claims and can exhaust its retries. Keep matching workers available until their recordings and summary jobs finish. With a shared queue, pause new starts and drain before changing modes. Check failed summaries and retry them under the original contract. Switching the default alone cannot reconcile outstanding work.

Baseline and shadow retain v1 behavior. Grouped deployments bind the five switches and release ID to the recording. The release ID covers application images and the deployment settings used for approval. Even a build change with identical switch values requires draining. Keep the corresponding build, secrets and settings available for retries and rollback. The disposable service test exercises conflicting ownership and summary reads, matching recovery and database restore. A mixed-version production rollback remains unverified.

### Desktop compatibility for reconnect and visibility

Update realtime before distributing the desktop build that waits for the `audio_ready` cursor. Older desktops can continue to use the existing per-channel recording receipts. The new desktop uses the cursor before assigning fresh frames and keeps the preceding sequence numbers for retained frames.

Qualify the grouped candidate with `LIVE_ALERT_DUAL_URGENT=true` for the critical and high alert layout. The queue acknowledgment records acceptance. A separate receipt records the warning reason painted on the active desktop surface. Compare speech to the last required viewer using the existing scorer and keep missing viewers and failed recordings in the denominator. The trace reports decision request and local response validation independently from delivery and background classification. Use the candidate and the frozen `15bfcae9` baseline with identical provider settings and labels. Treat the two-second bucket in older reports as descriptive.

### Grouped candidate configuration

All switches default to false. Keep them disabled pending release evidence. For a candidate, record each boolean under `languages.en.alertProfile` in the signed report and set the matching environment variables to `true` or `false`. Control, realtime and workers receive the same settings and release ID. Changing any value requires fresh evidence. A matching ID alone cannot establish that the observations came from the selected profile.

| Deployment variable | Evidence field | Effect |
| --- | --- | --- |
| `LIVE_ALERT_EVIDENCE` | `evidence` | Capture bounded source words in memory |
| `LIVE_ALERT_PAIRED` | `paired` | Validate comparison and assurance evidence during live decisions and recovery. Requires word capture |
| `LIVE_ALERT_DUAL_URGENT` | `dualUrgent` | Select two urgent positions on receipt-capable desktops |
| `DEEPGRAM_COMMERCIAL_CUES` | `commercialCues` | Request earlier confirmation of complete commercial clauses |
| `DEEPGRAM_CUE_ENDPOINTS` | `transitions` | Request earlier confirmation of deferrals and transitions |

Only the isolated test process can attach replay hooks. Source words stay in memory and may be unavailable after recovery. Never invent an amount when support is lost. The [local deployment probe](../scripts/verification/alerts/alert-contract.js) exercises the selection of the analyzer, capture buffer, cue detector, publisher and summary path. It replaces inference and transport and provides no provider quality or latency evidence.

## Reference

The English decision path at `89452586` is preserved in the integration commit. The first diagnostic ran on `97944659` with Muse Ember 1.1, minimal decision effort and no speculative reasoning. The first ten transcripts match the earlier complex speech clips. The remaining cases include two claims in one turn, two rules of the same category, changes of speaker, benign controls and the four stateful detectors. The production path also uses low effort for parallel classification. The [case list](../scripts/verification/alerts/english.js) maps each category to its detector, audience and evidence.

Run `bun test scripts/verification/alerts` for scorer regressions and state checks. For a billable synthetic **text-only** replay, set `META_API_KEY` in the process environment and run the following from the repository root.

```sh
LIVE_AI_PROVIDER=meta bun scripts/verification/alerts/decisions.js --live
```

Optionally append case IDs such as `combined two-rules pressure`. Nonzero exit means at least one selected case failed. The [initial sample](../.audit/alerts/english-baseline.json) records category matches only. It caught missed sibling warnings, a pressure detection gap, a failed scope decision and a free-support promise routed as a shared policy warning. Do not interpret a category match as proof of correct evidence, recipient or UI display.

## Measure speech through display

Use labeled audio with claim end times on the same monotonic clock as playback. Run `observeDisplay` from [display.js](../scripts/verification/alerts/display.js) in the desktop renderer before playback. The observer records the first live card with its entire nonempty reason visible after a paint opportunity and skips history copies. It checks viewport and ancestor clipping on both axes with one pixel of rounding tolerance. Join alert IDs to evidence and delivery receipts. A grouped indicator alone does not prove a hidden card was displayed. Record the leading card separately from expansion delays. Check native capture and device rendering independently from browser tests.

Run `bun scripts/verification/alerts/report.js traces.jsonl` with one line per session and case. Each line includes `session`, case `id`, `endByClaim` in milliseconds, `evaluations`, `accounted`, arrays of `errors`, `charges` in USD (null for an unmetered request), `withdrawals` and `renders`. A render has the actual source session, alert ID, claim, category, rule ID when applicable, recipient, renderedMs and recovery flag. Use the synthetic roles speaker and teammate for recipients. Withdrawal entries identify alert ID and recipient. The fixture supplies ground truth. Supply independently reviewed labels for held-out recordings. Keep raw recordings and provider credentials out of git.

The scorer reports raw counts, Wilson intervals, category breakdowns, precision, recall, critical recall and nearest-rank latency percentiles. Early, recovered, duplicate and wrong-audience events do not earn a true positive. A score marked eligible applies only to the submitted cases. It cannot certify production provider capacity or real-world accuracy. Record network failures and incomplete telemetry separately. Compare repeated interleaved runs with identical audio before claiming a speedup.

## Meeting-wide revisions

Run `bun scripts/verification/alerts/revisions.js` for five accelerated one-hour histories with a correction after 1,500 seconds, 360 distinct publications and duplicate delivery attempts. The runner checks the selected subject, an ambiguous correction, an unrelated speaker, exact withdrawals, retention of a sibling promise and cleanup. Retrieval times are for index lookup in one process. The test uses simulated time and a local publisher.

Run `LIVE_AI_PROVIDER=meta bun scripts/verification/alerts/revisions.js --live` with a key for eight billable synthetic text cases. [The first sample](../.audit/alerts/revisions.json) includes all five index trials and the provider token counts. A missing or malformed decision cannot authorize a withdrawal. Failed delivery of a risky replacement preserves the prior warning. Corrections only change the current meeting. The original transcript remains evidence. The summary projects exact same-channel, same-speaker, time-aligned matches onto a separate extraction copy and supplies unmatched corrections as qualified context.

## Desktop warning groups

With Chrome installed, run `bun scripts/verification/alerts/desktop.js` or set `CHROME_BIN` to a compatible Chromium executable. The test builds an isolated page with the production React overlay, alert mapper, queue, card and styles. Its temporary browser profile and assets are removed on exit. It checks speaker and teammate views at 320 and 376 pixels wide, scope, priority, expansion, withdrawal, duplicate events, history and mute. These checks exercise a Chromium renderer. The OS capture path and native Tauri WebView require separate device measurements.

A server event marked `grouped` enables the expandable list for that meeting. The backend emits this marker in grouped mode. Personal warnings require a matching user ID and team speaker, in the same session, before entering the list or history. The renderer measures individual cards after a paint opportunity. Hidden or clipped siblings earn no display credit until they become visible.

The owner sends grouped alerts directly to its local authorized sockets. Deploy the receipt-capable desktop first. The client sends an `alert_ack` only after accepting a warning or withdrawal into its queue. Each receipt matches the event ID, the exact connection and a single-use delivery ID. A missing receipt triggers one retry after 225 ms and a fresh membership check. Any unresolved recipient leaves the delivery incomplete. Switching to `baseline` uses the previous Redis transport. Admission still uses measured card visibility, so a muted, queued or hidden warning earns no display credit.

## Real speech replay

Use a private temporary directory with restrictive permissions. By default the live harness sends audio to Deepgram, context to Meta and text for embeddings to Google. It also writes text and provider diagnostics to stdout. Use only approved material, review provider retention, and remove the private inputs, browser profiles and logs after saving redacted measurements. Export `DEEPGRAM_API_KEY`, `META_API_KEY`, and `GEMINI_API_KEY` from the secret store. These runs are billable. Install the workspace dependencies, generate Prisma, and start the local Docker engine. No remote database is needed.

For the reviewed ten-clip complex speech fixture, use the identical private HTML file in each arm. The reference runner archives the pinned Git revision into a temporary directory and adds counters for the same viewers. It keeps its original multilingual Deepgram setting. The grouped candidate uses English. This comparison measures the whole configuration change. To isolate changes in reasoning, repeat with the same language in both arms. Run one warm-up followed by at least five interleaved pairs, record machine load, and keep failures in the denominator.

```sh
umask 077
private=$(mktemp -d)
export REPLAY_REFERENCE=$(git rev-parse HEAD)
for i in warmup 1 2 3 4 5; do
  bash scripts/verification/services.sh alert-reference "$CLIPS" >"$private/reference-$i.log" 2>&1
  LIVE_ALERT_MODE=grouped DEEPGRAM_STREAM_LANGUAGE=en bash scripts/verification/services.sh alert-audio "$CLIPS" >"$private/grouped-$i.log" 2>&1
done
bun scripts/verification/alerts/speech-report.js "$private"/reference-[1-5].log
bun scripts/verification/alerts/speech-report.js "$private"/grouped-[1-5].log
```

The scorer uses the last active ten-millisecond window above −40 dBFS in each clip as a proxy for the last word. It measures the first visible paint in Chromium. Read the strict rule-aware result and the category-only comparison separately. Delayed or recovered misses, alerts before the clip ends, wrong audiences, absent render times and unaccounted turns cannot earn full credit. A nonzero exit means at least one check failed.

The ten-clip report includes `timing` for strict matches and `categoryOnly.timing` for category matches. Each sample identifies the run and fixture at the last required viewer’s first valid display. Compare `displayMs` across repeated runs. The stage percentiles cover complete samples only. A missing or conflicting trace keeps its display time and increments `missing`.

`speechToFinalMs` uses the matching channel and audio end offset. It can be negative if the triggering turn ended before the clip did. The report estimates evaluation start from trace arrival minus total evaluation time. `estimatedWaitMs` includes endpoint handling and scheduling. `estimatedDispatchMs` covers the remaining interval before socket receipt after retrieval and decision. Trace transport can shift time between these estimates. `socketToDisplayMs` ends at visible paint. Keep `traceAfterSocketMs` separate. It overlaps the display path and can include later classification and ordered state updates.

If the embedding provider is unavailable, set `REPLAY_EMBEDDING_OUTAGE=1` in both replay commands to exercise a failed vector lookup without calling the embedding API. The disposable harness counts rejected embeddings and verifies the injected fault. Keep these runs separate. Deepgram and Ember still receive audio and text respectively and can incur charges. Signed production evidence requires `languages.en.embeddingMode` set to `provider`.

The pinned ten-clip fixture also reports `riskPhrase`. This uses the end of the deciding words in [four reviewed clips](../.audit/alerts/claim-times.json). Later words can still qualify the risk. New runs time the audio frame containing the phrase. Older captures estimate that time from the waveform and the recorded clip end. Attribution still uses the whole source interval. These cues were reviewed after listening to this fixture and cannot qualify as independent evidence.

In [five matched outage pairs](../.audit/alerts/complex-speech-outage.json), grouped delivery reached both Chromium viewers when required. It scored 35/35 intended displays and 20/20 distinct risks, including 15 critical risks. The older build scored 5/20 with exact rule checks and 18/20 when only category and audience had to match. It omitted custom rule IDs. One warning preceded the end of its clip and one was absent. The grouped build had no extra warnings on these repeats. Only two categories were exercised.

| Measurement | Earlier build, category and audience | Grouped build, exact rule and audience |
| --- | ---: | ---: |
| Full clip, median / p95 | 1,981 / 3,432 ms | 1,941 / 2,505 ms |
| Full clip, under 2 s | 9 / 20 | 12 / 20 |
| Earlier phrase, median / p95 | 3,279 / 4,416 ms | 3,801 / 4,393 ms |
| Earlier phrase, under 2 s | 0 / 20 | 2 / 20 |
| Median known cost per meeting-hour | $1.074 | $0.961 |

The clip-end improvement does not hold for median phrase latency. The grouped run already spent a median 2,244 ms waiting for final text on the hotel order and 2,839 ms on publication. The revised discount spent 1,365 ms between the first final and analysis while the speaker could still correct the amount. Maintain both clocks and test any faster endpoint against explicit changes, reversals and missed speech. The 10.5% lower estimated hourly rate reflects cheaper English transcription. Known decision and classifier token charges increased from $0.0252 to $0.0280 across the five measured runs in each arm. The combined replay subtotal including both warmups was $0.4696. Actual invoices and charges for requests without token receipts remain unknown.

For a longer meeting, freeze expected claims, controls, time windows and recipients before testing. Supply approved mono 16 kHz signed little-endian PCM and its SHA-256 digest. The harness plays it in real time on the remote channel, sends silence on the microphone, opens two viewers and does not seed sales policies. Run both commands with identical inputs. Afterward, inspect the source of each alert and the speech around each missed claim privately. Time proximity alone cannot establish a match.

```sh
bash scripts/verification/services.sh alert-reference-meeting "$PCM" "$SHA256" >"$private/previous.log" 2>&1
LIVE_ALERT_MODE=grouped DEEPGRAM_STREAM_LANGUAGE=en bash scripts/verification/services.sh alert-meeting "$PCM" "$SHA256" >"$private/current.log" 2>&1
bun scripts/verification/alerts/meeting-report.js "$private/previous.log"
bun scripts/verification/alerts/meeting-report.js "$private/current.log"
```

Source and display positions are relative to playback after removing the leading silence. Cite both the last meaningful word and the provider's final segment endpoint if the speaker continues talking. Count one issue across multiple viewers, then report display performance per recipient. The report omits transcript text, model-generated prose, user IDs and credentials. The meeting is a development case once used for tuning.

In the public engineering review, the [two preselected prompts](../.audit/alerts/engineering-review-labels.json) were both displayed in the [replay](../.audit/alerts/engineering-review-recheck.json). A [second model reviewer](../.audit/alerts/engineering-review-blind.json) saw only the anonymized transcript. It agreed about deferring the attribution question, preferred asking when an assigned metric change would take effect, and considered the unowned security reporting gap an optional prompt. Only one of its two medium prompts overlapped the two issued warnings. Keep both label sets. Resolve these judgment calls through independent human review before drawing accuracy conclusions.

### On-device MiniLM replay

The grouped diagnostic can compute topic embeddings on the machine running the verification harness. Only the embedding step moves locally. Deepgram receives the two audio streams and Muse receives meeting context. Use a new disposable fixture with no pre-existing client vectors. The subprocess talks over private pipes, checks both model files against pinned hashes and receives no provider credentials. The harness leaves production settings, the 0.65 topic cutoff and the 768-dimensional archive unchanged.

Prepare the [INT8 ONNX export](https://huggingface.co/Xenova/all-MiniLM-L6-v2/tree/main/onnx) in a private temporary directory. Use Linux, Python 3.12 and the dependency versions below. Do not point the replay at an untrusted virtual environment. The [worker](../scripts/verification/alerts/minilm.py) verifies the ONNX and tokenizer files before inference.

```sh
umask 077
private=$(mktemp -d)
model="$private/minilm"
mkdir "$model"
uv venv --python 3.12 --no-cache "$model/venv"
uv pip install --no-cache --python "$model/venv/bin/python" onnxruntime==1.32.0 tokenizers==1.0.1 numpy==2.5.5
curl -fsSL https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/onnx/model_quantized.onnx -o "$model/model.onnx"
curl -fsSL https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/tokenizer.json -o "$model/tokenizer.json"
```

For the GitLab engineering review use the approved 1,450-second mono PCM with the [reference digest](../.audit/alerts/engineering-review-integrated.json), original muted intervals and the private roster described below. Supply the original host as the one expected introduction, corresponding to gallery slot A. Export the Deepgram and Meta keys before starting. Confirm budget and available provider quotas. Keep all logs inside the private directory.

```sh
SHA256=8ba807a5e9428c8f755554f70f578acf499de889ad792b2f67814335c7210bbe
REPLAY_REFERENCE=$(git rev-parse HEAD) REPLAY_NAMES="$private/roster.json" \
  REPLAY_MINILM_DIR="$model" REPLAY_EMBEDDING_OUTAGE=0 GEMINI_API_KEY=disabled-local-replay \
  LIVE_ALERT_MODE=grouped DEEPGRAM_STREAM_LANGUAGE=en DEEPGRAM_CUE_ENDPOINTS=true \
  bash scripts/verification/services.sh alert-meeting "$PCM" "$SHA256" >"$private/local.log" 2>&1
bun scripts/verification/alerts/meeting-report.js "$private/local.log"
gallery=.audit/alerts/engineering-review-gallery.json
bun scripts/verification/alerts/diarization.js "$private/local.log" "$PCM" "$gallery" A
bun scripts/verification/alerts/speaker-boundaries.js "$private/local.log" "$PCM" "$gallery" A
NODE_ENV=test LARITY_RELEASE=fixture REPLAY_MINILM_DIR="$model" \
  bun scripts/verification/alerts/minilm-retrieval.js "$private/local.log"
```

Require a successful exit and all integrity checks. Confirm that the local model completed every counted request, the worker generated 384-dimensional unit vectors, no embeddings failed, and the audio digest matches. Report truncations. Latency includes local pipe round trips after warm-up. CPU time covers tokenization through pooling, excluding startup, IPC and serialization. Peak resident memory covers the Python process. Check the alert content against the original labels and required viewers, including all unscheduled prompts. Score timing at the last rendered viewer. The extra offline retrieval diagnostic re-embeds durable turns and searches them using the prewritten label reasons. Broad or overlapping windows can overstate retrieval quality. Do not choose a production threshold from this single meeting.

#### GitLab diagnostic result

The [MiniLM recording replay](../.audit/alerts/engineering-review-minilm.json) used the exact PCM digest, English quiet cues, simulated host confirmation and two viewer roles from the [earlier outage test](../.audit/alerts/engineering-review-integrated.json). These were separate live runs with different speech segmentation and model timings. We cannot attribute differences to MiniLM alone.

| Measurement | Forced embedding outage | Local MiniLM |
| --- | ---: | ---: |
| Final transcripts | 196 | 230 |
| Expected issues displayed, extra issues | 2/2, 0 | 2/2, 0 |
| Attribution deferral to last viewer | 1,576 ms | 1,648 ms |
| Security handoff to last viewer | 1,860 ms | 2,198 ms |
| Classifier timeouts | 17/182 | 24/216 |
| Estimated metered speech and reasoning cost | $0.4043 | $0.4149 |

All 230 MiniLM calls succeeded. The local median was 6 ms and p95 was 15 ms. The Python process peaked at 152.2 MiB and used 1.334 seconds of measured inference CPU time. The second alert missed the two-second target. Its retrieval took about 2.5 ms and its decision took 1,606 ms. From the earlier security proposal it took 10,938 ms. Two labels cannot establish tail latency or critical recall.

The [offline scorer](../scripts/verification/alerts/minilm-retrieval.js) found a matching window among the first three results for 10 of 13 label prompts. The attribution prompt ranked 52nd. In an exploratory follow-up, appending up to two prior turns left top-three hits unchanged and reduced first-place hits from nine to seven. Reconstructing topics at 0.65 yielded 203 groups for 225 turns, including 188 singletons. Validate topic grouping and search separately on held-out meetings before migrating the archive.

#### Calibration and classifier budgets

Run the [calibration](../scripts/verification/alerts/minilm-calibration.js) in the same private environment. No meeting or provider credentials are required.

```sh
NODE_ENV=test LARITY_RELEASE=fixture REPLAY_MINILM_DIR="$model" \
  bun scripts/verification/alerts/minilm-calibration.js
```

[All-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2) learns sentence similarity from paired texts. The local CPU worker tokenizes one unpadded utterance at a time, limits input to 256 WordPieces including special tokens, averages the contextual token vectors and normalizes the 384-dimensional result. All tokens are attended because there is no padding. Cosine measures direction in that embedding space. A high score can reflect the same subject with a different owner, date or polarity. A match only supplies evidence for the decision. Keep Gemini's 768-dimensional archive separate. Where historical coverage is required, the local path reports unavailable memory.

The [synthetic sweep](../.audit/alerts/minilm-calibration.json) tests 20 topic and 20 commitment queries against all statements in their respective sets. A 0.35 floor for continuing the last topic and 0.45 for commitment candidates gave the best pairwise F1 on the tested grid. Use the lower floor only for the immediately preceding topic within 30 seconds. The stricter 0.45 return threshold and 30-second limit are conservative choices pending labeled meeting boundaries. Gemini retains 0.65 and 0.80.

On 16 separate English commitment queries, the new floor admitted 14 correct pairs and 3 of 240 distractors. All 14 correct pairs ranked first. The old floor admitted nothing. With no floor, 15 ranked first, but every distractor was eligible. A lexical boost reduced development top-one hits from 14 to 13 and did not help on the holdout. Keep plain cosine and at most three matches. Track sentence and trailing-context searches offline to avoid adding inference to live decisions.

The grouped Ember decision and classification run separately. A stand-alone floor transfer with an unresolved obligation can use shorter instructions when no competing evidence or rules require the full prompt. With the default three-second classifier timeout, grouped Ember jobs expire if still queued at three seconds. Admitted jobs have up to five seconds including queue time. Custom timeouts remain unchanged. Track requests exceeding three seconds, late successes, queue expiries and hard timeouts separately. Extra time can recover background evidence but cannot establish a faster alert. Monitor ordered commit lag under load before rollout.

#### Recalibrated GitLab results

**Hold production rollout.** The [four complete replays](../.audit/alerts/engineering-review-minilm-tuned.json) used the same PCM digest, two viewers, live Deepgram and Muse Ember 1.1. The two expected alerts are medium clarity prompts. Times run from the same estimated cue to the slower viewer's display. A miss counts against the target. The security cue is the handoff, 8.74 seconds after the initial proposal.

| Revision | Attribution | Security | Extra issues | Classifier timeouts | Metered estimate |
| --- | ---: | ---: | ---: | ---: | ---: |
| Prior MiniLM | 1,648 ms | 2,198 ms | 0 | 24/216 | $0.4149 |
| d6f785a8 | 1,391 ms | 2,341 ms¹ | 3 | 0/193 | $0.4136 |
| 97c2d7e5 | Miss | 1,609 ms | 2 | 2/189 | $0.4121 |
| 85976fbd | 1,701 ms | 2,384 ms | 0 | 1/200 | $0.4172 |
| 6cc74b47 | 8,111 ms | Miss | 1 | 0/193 | $0.4144 |

¹ The topic tracker generated this generic prompt at the handoff. Muse's nomination fell below the confidence floor. The first two trials exposed false prompts from treating topic changes as proof of unfinished work. The third and fourth trials require a grounded decision for grouped MiniLM clarity alerts. This removes an independent fallback for implicit transitions. The shorter stand-alone handoff prompt was never selected. The third trial's two correct displays had a median of 2,042.5 ms versus 1,923 ms before tuning.

The latest trial had 14 successful classifications taking over three seconds. Longer bounded background processing reduced observed timeouts. Two live decisions were incomplete, including one pipeline timeout. The additional client backtrack during the metrics discussion lacked conflicting terms. Its source turn was later marked recovered. The security handoff reached the model and received no nomination. For attribution, Deepgram combined speech after the cue into the final transcript. Final receipt took 6,476 ms from the cue and display took another 1,635 ms. Only one quiet-cue finalization was sent, compared with two in the preceding run. Inspect endpoint detection against the interim stream and assess grounded decisions on independent recordings before changing confidence thresholds.

All 209 local embeddings completed on the latest replay, with 5 ms median, 14 ms p95, 1.219 CPU seconds, 148 MiB peak worker memory and zero truncations. For those same 203 durable first revisions, the previous topic floor reconstructed 185 groups with 173 singletons. Adaptive thresholds produced 111 groups with 82 singletons. Fewer singletons do not establish topic accuracy. Top-three label-window hits stayed at 10/13 versus the earlier MiniLM run. Sentence splitting cost 227 additional embeddings without improving top-three hits. Simulated speaker naming reached 94.28% precision and 98.41% recall for one confirmed contact. Voiced agreement was 96.91%. The four estimates total $1.6573 before unmetered work, infrastructure and post-meeting processing.

#### Isolating endpoint and decision variability

Use the same approved 1,450-second recording and digest as the earlier full runs. The reference was decoded in five separate segments. For reproducible PCM, seek both original input tracks before demuxing, stream-copy the video and audio into a temporary MP4, then decode each segment separately to mono 16 kHz signed little-endian PCM. Copy at most the segment length into a zero-filled buffer at its start offset. The half-open intervals in seconds were [0, 30), [43, 484), [484, 925), [942, 972) and [987, 1450). A single continuous resample followed by muting produced a different digest. Verify before replaying.

With the private PCM and completed local MiniLM log from the full harness, prepare a trusted comparison tree. These scripts load executable modules from the supplied tree. Run only with a reviewed baseline.

```sh
mkdir -p "$private/previous"
git archive a4ef4846 packages/meeting-mode/src packages/stt/src | tar -xf - -C "$private/previous"
ln -s "$PWD/node_modules" "$private/previous/node_modules"
ln -s "$PWD/packages/meeting-mode/node_modules" "$private/previous/packages/meeting-mode/node_modules"
bun scripts/verification/alerts/cue-sensitivity.js "$PCM" "$private/previous" > "$private/cues.json"
NODE_ENV=test LARITY_RELEASE=fixture LIVE_AI_PROVIDER=meta LIVE_ALERT_MODE=grouped LOG_LEVEL=silent \
  bun scripts/verification/alerts/decision-consistency.js "$private/local.log" "$private/previous" --spoken-policy \
  > "$private/decisions.jsonl"
```

The [endpoint sweep](../scripts/verification/alerts/cue-sensitivity.js) uses real PCM with simulated interim text and delivery offsets across 32 frame alignments. Each input yields at most one request. It measures eligibility to request a provider final. The [decision comparison](../scripts/verification/alerts/decision-consistency.js) makes 40 billable Muse requests. It alternates the first version for five rounds, keeping the transcript, up to eight preceding turns and two synthetic negative controls fixed. The optional spoken-policy case reconstructs a keyword-derived policy from the earlier security statement. It excludes unrelated live state, uses unknown speaker identity and does not exercise ASR or browser rendering. The controls alter only the immediately preceding statement to assign or close the work. Confirm intended turns privately when changing the input log.

Use `--history` in place of `--spoken-policy` for the longer comparison. This reconstructs up to 48 earlier turns within 120 seconds and applies the structural constraint detector to preceding speech. It preserves up to 24 inferred constraints. Use the log from the first replay below to match the benchmark inputs. The shorter variant omitted context that affected the handoff decision.

#### Endpoint and handoff results

The [endpoint and Muse report](../.audit/alerts/engineering-review-endpoints.json) includes four real-time runs on identical PCM, the endpoint sweep and seven sets of 40 paired Muse requests. Each full run tested a different revision. Only the last one used the final handoff instructions.

| Revision | Deferral | Handoff | Extra issues | Classification timeouts | Decision p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Previous 6cc74b47 | 8,111 ms | Miss | 1 | 0/193 | 1,726 ms |
| a790e14b | 1,453 ms | Miss | 0 | 0/187 | 1,852 ms |
| a684fedf | 1,683 ms | Miss | 0 | 2/183 | 1,710 ms |
| 8cd181b6 | 1,620 ms | Miss | 0 | 0/186 | 1,701 ms |
| 94dbf7de | 1,638 ms | 2,088 ms | 0 | 1/190 | 1,721 ms |

Deepgram acknowledged both finalization requests in each new run. The deferral ranged from 1,453 to 1,683 ms. The final handoff took 441 ms to receive the transcript, 1,603 ms for the Muse decision and 44 ms for the remaining work through the slower viewer. Timing from the earlier proposal gives 10,828 ms. The two-alert median was 1,863 ms. Only one of two alerts met the strict target. A separate decision timed out, four turns recovered and one background classification timed out. No alert deliveries were missing.

The original short-context comparison passed 20/20 checks on 8cd181b6. Reconstructing two minutes of context reduced this to 17/20, with only two of five correct handoffs. The final prompt separates the cited action and subsequent speech from background material while preserving both sets of evidence. It kept the confidence floor and citation checks. On the longer paired trial it passed 20/20 versus 16/20 for a4ef4846. Decision medians were 1,152 and 1,255.5 ms respectively, with overlapping ranges of 636–1,936 and 721–1,957 ms. Five repeats of four examples cannot establish a speed advantage or general accuracy. The separate required gap response was removed after it missed four of five handoffs in the first trial.

The latest full estimate was $0.4122, approximately $1.015 per meeting-hour. The four replays and 280 isolated calls together cost an estimated $1.68 before unmetered requests and infrastructure. Keep the production latency gate open pending repeated independent speech and concurrency tests. The single successful full handoff remains above two seconds.

#### Repeated cue windows

The [five shorter checks](../.audit/alerts/engineering-review-window-repeats.json) ran on 5ddd5ff3, with the same application code as 94dbf7de. Concatenate the verified recording's [210, 248) seconds, two seconds of zero samples and [1212, 1252) seconds. Verify the resulting 80-second SHA-256 digest `358c22021da0e8f4667d0e0919a796b4586b6c2dd0ce4d92516555b341197d5e`. Run the local MiniLM meeting harness in a fresh session each time without the temporary roster. The fixed speech endpoints shift to 26,450 and 72,110 ms. Check source and reason against the original subjects and require matching live displays to both viewers.

| Trial | Attribution deferral | Security handoff |
| --- | ---: | ---: |
| 1 | 2,145 ms | 1,683 ms |
| 2 | 1,958 ms | 1,630 ms |
| 3 | 1,639 ms | 2,043 ms |
| 4 | 2,091 ms | 2,080 ms |
| 5 | 1,954 ms | 1,575 ms |

All ten expected alerts appeared without extras, withdrawals or missing displays. Six arrived under two seconds. Median speech-to-display time was 1,956 ms, ranging from 1,575 to 2,145 ms. The median cue-to-final time was 415 ms and the median Muse decision took 1,513 ms. These are separate distributions. All ten finalization requests were acknowledged, and all 60 classifications completed. Estimated metered cost for the five sessions was $0.1266. There are only two distinct positive examples and less prior context than the full recording. These measurements do not establish consistent sub-two-second delivery or production accuracy.

#### Confirmed transcript timing regression

After the live runs, the local socket test varied arrival of a confirmed deferral from 0 to 160 ms after voice in 32 ms steps, withholding the next provider message. On 0e4d18a2 only the two arrivals at or after 128 ms delivered by the later of confirmation and the quiet threshold. On 9aafc40 all six delivered exactly once with zero Finalize requests. Resumed voice or a revised interim cancels pending release. Interim text still requires provider confirmation. Reproduce with `bun test packages/stt/src/deepgram/streaming/{connection-anchor,cue-endpoint}.test.ts`. This measures event ordering locally. The live timing figures above predate this change and include no estimated savings from it.

### Speaker and name checks

Only the authenticated host can send audio frames. Larity assumes the host is the person using the microphone on track 0. A shared room microphone or audible echo can break that assumption. When a microphone turn lacks a voice label (`999`), it takes the current joined host's identity for that turn alone. In the absence of a joined host the speaker stays unknown. System audio (`1999` when unassigned) can include many people, so its fallback always stays anonymous. Neither fallback creates a reusable voice assignment. A number alone cannot establish a person's identity.

Freeze the speaker intervals and expected introductions before testing. Use a private JSON file with the recording `digest`, a `members` array of temporary display names, and an `expected` array of unique contacts in introduction order. The harness simulates host acceptance of only those contacts. It verifies the database mapping and both viewers. Keep the roster, clips and raw logs out of Git. Run the scorer on a failed replay too. A missing introduction counts as missed speech.

```sh
REPLAY_REFERENCE=$(git rev-parse HEAD) REPLAY_NAMES="$private/roster.json" \
  LIVE_ALERT_MODE=grouped DEEPGRAM_STREAM_LANGUAGE=en DEEPGRAM_CUE_ENDPOINTS=true \
  bash scripts/verification/services.sh alert-meeting "$PCM" "$SHA256" >"$private/names.log" 2>&1
bun scripts/verification/alerts/diarization.js "$private/names.log" "$PCM" "$private/intervals.json" A B
```

The trailing letters identify reference speakers in the same order as `expected`. Supply only `A` for the [public gallery](../.audit/alerts/engineering-review-gallery.json). Omit all letters for anonymous scoring alone. Each interval gives start and end seconds followed by a reference letter. Record sample spacing, edge exclusion and the audio energy threshold in the same file. Use the exact recording digest. Name attribution uses the latest saved revision per turn. Anonymous scoring allows a one-to-one renumbering of the original voice clusters. The [speaker checks](../.audit/alerts/named-speech-recheck.json) show both, including a missed introduction and withheld speech. Silence, omitted windows and speaker transitions limit interpretation.

In the [public meeting recheck](../.audit/alerts/engineering-review-recheck.json), Larity caught the two prespecified gaps in follow-up ownership. The earlier false reversal did not recur. The slower screen displayed the warnings 1.840 and 2.056 seconds after the estimated cues. The first recognized contact's name was wrong on 12.8 seconds of stable speech. These figures describe a meeting used during development. Independent recordings and verified capacity remain mandatory for release.

With [embeddings deliberately unavailable](../.audit/alerts/engineering-review-outage.json), the same two warnings took 1.421 and 2.354 seconds. A routine agreement produced an incorrect reversal during background review. The [speaker comparison](../.audit/alerts/speaker-outage-replay.json) matched nine anonymous clusters to nine gallery speakers on 800.6 of 821.2 seconds of stable speech. The confirmed name appeared on 10.8 seconds of another speaker's speech. Approval in these checks was simulated. Withholding an uncertain name is safer than assigning a different speaker's words to a contact.

Three [paired complex speech trials](../.audit/alerts/complex-speech.json) exposed both a precision problem and a latency problem. Grouped delivery matched all 12 intended risks, added three unwanted clarity prompts and reached every required screen within two seconds for five risks. [Earlier silence triggers](../.audit/alerts/silence-endpoints.json) did not improve the median and one changed a percentage in the transcript. Keep those triggers disabled.

The [receipt-verified repeat](../.audit/alerts/engineering-review-receipts.json) reached both screens in 1.429 seconds for the attribution discussion. The model stage took 1.472 seconds on the security metrics handoff and yielded no warning. This counts as a miss against the frozen labels. A [blind second review](../.audit/alerts/engineering-review-blind.json) agreed with prompting on attribution but regarded the metrics concern as optional. No warning was lost in delivery. The earlier false reversal disappeared from review.

In the [turn-level comparison](../.audit/alerts/speaker-boundaries.json) the confirmed name matched 13 of 13 samples for the delivered alert and nine of nine for the missed one. The earlier agreement still had the wrong name on eight of eight. A retrospective check flagged 5.6 of the 10.8 seconds with the wrong name and zero correctly named seconds in the scored windows. It required 7.16 to 12.72 seconds of subsequent speech. This is a repeat on the same recording.

The [instrumented repeat](../.audit/alerts/engineering-review-diagnostics.json) at `16f24ac2` matched both medium follow-ups with no other alerts. The last viewer saw the [postponed attribution discussion](https://www.youtube.com/watch?v=qGFoZ8yodc4&t=230s) after 1,569 ms and the [security reporting handoff](https://www.youtube.com/watch?v=qGFoZ8yodc4&t=1215s) after 2,002 ms. The second exceeded the target by less than the precision of the cue estimate. Counting from the earlier proposal gives 10,742 ms. Both classifiers succeeded on the alerts, while 15 of 190 timed out across the meeting. All 199 turns were accounted for, including three recovered turns and six filtered acknowledgements. The [independent model review](../.audit/alerts/engineering-review-blind.json) considered the second prompt optional. This repeatedly tuned recording has no labeled critical cases and cannot establish production accuracy.

The [integrated replay](../.audit/alerts/engineering-review-integrated.json) at `b0c11478` matched both preselected follow-ups in 1,576 and 1,860 ms at the last viewer, a 1,718 ms median. From the earlier security proposal the second took 10,600 ms. Seventeen classifiers timed out and one incomplete decision recovered. Deepgram and Ember ran live with an injected embedding outage. Four displays and four acknowledgments reconciled, with no duplicates or additional findings. A second blind reviewer would have held both prompts and asked about two different measurement changes. Keep both independent model judgments beside the original labels in the [speech review](reviews/live-alerts/02_speech.md).

The latest two replays each had ten clusters for nine reference speakers. On 821.2 seconds of stable gallery samples, 794.8 seconds matched, 22.0 conflicted and 4.4 had no coverage. After simulated host confirmation, one name was correct for 211.0 seconds and incorrect for 15.2 seconds across seven turns. Both alerts agreed with the gallery throughout their sampled windows. The [archive simulations](../.audit/alerts/public-correlation.json) transferred the correct name for 154.8 or 156.8 seconds, depending on batch segmentation. Mixed voices explain most of the loss. The dispute fix had no effect on this recording because no one gave a conflicting introduction. A stricter timing filter also removed correct speech near transitions in two runs. Leave it out of the live path.

Use the [name boundary diagnostic](../scripts/verification/alerts/speaker-boundaries.js) to identify turns worth listening to after a replay. Run it on the same private inputs and anonymous letters used by the name check.

```sh
bun scripts/verification/alerts/speaker-boundaries.js "$log" "$pcm" "$gallery" A
```

It checks an abrupt return to an earlier speaker followed by a longer contribution from a new voice. The report separates correct, incorrect and unscored speech on flagged turns. The flag requires future speech. An actual interjection can have the same timing, so this diagnostic never changes a speaker or routes an alert.

## Recovery and capacity checks

- Run `bash scripts/verification/services.sh` against disposable local services to exercise lease loss, replay, durable writes, rollback, revoked membership, corrections after closure, immutable manifests and cleanup.
- Run `LIVE_ALERT_MODE=grouped bun scripts/verification/alerts/soak.js --render` for the wall-clock simulation. It ramps through 1, 10, 25 and 50 rooms before holding 100 for an hour and overloading at 110. One room has a forced restart. Another has sustained slow decisions. The browser sees the first two rooms. The others measure publication. The input clock begins at final transcript submission. The test uses simulated providers and storage. Keep all stage records and require the final completion event.
- Repeat the simulation with `--healthy` to isolate queueing under the same turn schedule. This disables the restart, forced provider errors, classifier failures and slow outliers. Both profiles use scripted decisions and exclude speech recognition time.
- Run `MEETINGS=100 SECONDS_TO_RUN=14400 bash scripts/verification/services.sh capacity` for the separate four-hour transport exercise. The harness defaults to grouped delivery. Set `LIVE_ALERT_MODE=baseline` to repeat with Redis forwarding. It uses real sockets, recording, PostgreSQL, Redis and S3-compatible local storage with stub speech. It writes about 92 GB of logical audio. Use adequate free space. Only use `COMPRESSED_FIXTURE=1` on a compression-enabled volume after calibrating a short run. The watchdog stops the compressed fixture at a 16 GiB free-space floor. After sealing, a paged reader checks offsets and compares every stored byte with the sent sequence, room and channel. The post-seal time is reported separately. Set `DROP_FIRST_ALERT_ACK=1` to require exactly one retry on the intentionally lost receipt.
- Run `bun scripts/verification/alerts/usage.js "$LIMITS_JSON"` before a provider load test. Supply project-specific limits, language, expected request rates including retries and token counts. Quotas must include other workloads and simultaneous bursts. Set `embeddingCallsPerMinute` to the observed final segment rate per meeting and supply `limits.embeddingRequestsPerMinute` and `limits.remainingEmbeddingRequests` for the project. Each final segment can trigger a vector lookup before statements merge. A successful estimate is a planning check. Obtain a test budget and verify billing independently.

The [100-room forecast](../.audit/alerts/provider-capacity.json) uses the engineering review as a workload example. At that average rate, 100 rooms would use about 1,556 Ember calls, 3.26 million reported tokens and an estimated 833 embedding calls per minute. The historical single-decision forecast reserved 8,259,000 tokens per minute for 3,000 Ember calls at the aligned peak. With the same historical prompt sizes and no retries, the paired release requires **9,795,000 reserved tokens per minute**. The paired planner reserves 1,536 output tokens per decision, including retries, and 1,024 per classifier request. Set `paired: false` in the input only for the 512-token unpaired path. The output reservations affect capacity. Estimated spend uses expected token consumption separately. The measured project headers indicated 3,000 calls and 4 million tokens per minute. A vector provider rejection showed a 1,000-call daily project quota. Two speech channels per meeting require 200 simultaneous diarized streams. Verify project limits before any live load test.

Track transcription, decision, classifier, embeddings, retries, recovery and infrastructure separately. Exclude duplicate line items from the total. The estimates use [Deepgram list prices](https://deepgram.com/pricing) and [Meta token prices](https://dev.meta.ai/docs/pricing-rate-limits). Rates, cache discounts, timed-out usage and final invoices may differ. Missing costs stay unknown.

### Recording and alert delivery

The [matched recording trials](../.audit/alerts/transport-trials.json) used 100 rooms and 1,500 local sockets for 24 seconds per run. Each variant had a warmup and five measured runs in alternating order. Pacing upload starts alone still allowed an authorization timeout in one run per variant. The failed runs withheld 16 displays before pacing and 1,600 with pacing. Authorization stayed closed when the roster check exceeded its 500 ms budget.

In the second comparison all five runs passed for each schedule. Staggering the first cut across rooms reduced median upload wait p95 from 798.5 to 511.1 ms and recording wait p95 from 249.3 to 89.3 ms. These histograms retain the last 1,024 completed waits. Median full-run personal socket p95 moved from 211 to 202 ms. Median worst audio-clock lag rose from 341 to 347 ms. Median object count increased from 1,200 to 1,346 on these short runs. The first cut adds at most one object per uninterrupted channel. The following objects retain their original size.

The isolated [four-hour transport test](../.audit/alerts/transport-four-hours.json) passed on `b9258b12` with Bun 1.3.14. All 11,252,600 receipts reconciled, including the deliberate single retry. All 703,252 recording objects matched 92,160,000,000 bytes of expected synthetic audio. Personal socket P50/P95 was 70/96 ms. Recognition was stubbed. This clears a local transport check only. See the [operations review](reviews/live-alerts/03_operations.md) for the prior failed runs and disk measurements.

### Simulated results at 100 meetings

On the same 263,000-turn schedule, the [earlier run](../.audit/alerts/simulated-hour.json) delivered 6,197 of 6,575 scripted critical risks live. The [priority and retry run](../.audit/alerts/simulated-hour-priority.json) delivered 6,516 live (99.10%) and recovered the other 59. It left zero unresolved or unaccounted turns, duplicates or detected crossing between meetings. All 165 overload risks arrived live at 110 rooms. Both runs had a peak backlog of ten. The later run also uses shorter speaker aliases, explicit 429/503 errors and stricter checks for data crossing rooms. This comparison measures the combined changes.

The live publication median rose from 1,249 to 1,268 ms and p95 from 1,692 to 2,759 ms. The live percentile excludes recoveries, so rescuing slower requests changes its denominator. Only 6,105 of 6,575 (92.85%) arrived live in under two seconds. The permanently slow room alone missed that deadline for 98 risks. See [all 100 rooms](../.audit/alerts/simulated-hour-priority-rooms.csv). The browser sample displayed 133 of 135 within two seconds, with a 1,613 ms p95. These clocks start with a final turn and exclude transcription. This test fails the latency requirement and cannot establish provider accuracy or capacity.

The [burst scheduling run](../.audit/alerts/simulated-hour-burst.json) published 6,570 of 6,575 live (99.92%) and recovered five. Of all expected risks, 6,161 (93.70%) published live in under two seconds. Median live publication took 1,272 ms and p95 took 2,744 ms. The peak backlog was 11 turns. Across the [room results](../.audit/alerts/simulated-hour-burst-rooms.csv) no turn was unaccounted for or unresolved. Both sampled screens covered all 135 expected risks, with 133 under two seconds and a 1,656 ms p95. The test replaces transport with a fixture and does not measure the client receipt protocol.

The [healthy simulation](../.audit/alerts/simulated-hour-healthy.json) published all 6,575 scripted risks live and 6,567 within two seconds. Median time from final submission to publication was 1,243 ms and p95 was 1,569 ms. In the two rooms with a real browser renderer, all 135 live warnings appeared and 134 appeared within two seconds. The display median was 1,263 ms and p95 was 1,587 ms. The 110-room follow-on published 165 of 165 warnings within two seconds.

The first and last ten minutes had publication p95 of 1,484 and 1,620 ms. Submission to first analysis, including deferred turns, rose from 131 to 301 ms at p95. Of 263,000 turns, 6,551 finished via background analysis. Peak outstanding work was seven turns in one room. All work drained within 677 ms after the target interval. The [per-room results](../.audit/alerts/simulated-hour-healthy-rooms.csv) include the slowest display and the longest wait. The harness holds turn rows throughout the run. Its memory and scheduler measurements include that cost. The experiment did not isolate the cause of the increase.

The [healthy](../.audit/alerts/simulated-hour-healthy-repeat.json) and [degraded](../.audit/alerts/simulated-hour-burst-repeat.json) repeats ran separately with Bun 1.3.14 and the same engine. Both reconciled every turn, with zero duplicates, audience violations or unresolved outcomes. The clocks start at scripted turn submission. Only two rooms had Chromium displays.

| One hour at 100 meetings | Healthy | Degraded |
| --- | ---: | ---: |
| Live / recovered / missing warnings | 6,575 / 0 / 0 | 6,570 / 5 / 0 |
| Published under two seconds | 6,575 / 6,575 | 6,179 / 6,575 |
| Publication median / P95 | 1,149 / 1,464 ms | 1,182 / 2,622 ms |
| First / last ten-minute publication P95 | 1,462 / 1,464 ms | 2,616 / 2,452 ms |
| Desktop displays under two seconds | 135 / 135 | 133 / 135 |
| End drain | 524 ms | 2,005 ms |

The degraded P95 missed the release target despite the small scheduler wait. Some scripted model calls alone last 2,750 ms. An ordinary one-hour workload showed no cumulative queue growth in this test. Confirm the result with actual providers before admitting a pilot.

### Cost of the experiments

The [reconciliation](../.audit/alerts/test-spend.json) estimates $4.9664 for 46 two-channel replays, $0.2534 for separate text experiments, $0.2146 for additional speech endpoint probes and $0.2513 for prerecorded transcription. The estimated subtotal is $5.69, or $5.78 with a separate batch diarization charge at $0.002 per minute. The nine public-meeting runs already contribute $3.74 to the replay line. Count each run once even if it has several score reports. Simulated traffic adds no model requests. The last public replay alone cost an estimated $0.4043 for 1,461.76 seconds including padding, about $0.9957 per meeting-hour at that workload.

These figures use [Deepgram](https://deepgram.com/pricing) and [Meta](https://dev.meta.ai/docs/pricing-rate-limits) list prices. Embeddings, missing usage receipts, unobserved retries, audio generation and infrastructure remain unpriced. No provider invoice was available. Do not use these numbers in place of the signed billing reconciliation.

## Signed English evidence

For each signed room in `languages.en.rooms`, include `{session, tenantId, canary, sourceSha256, startMs, endMs, authorizedViewers, samples, integrity}`. Use a common clock for room boundaries and room-relative milliseconds for other times. The lengths of the unique per-room viewer lists sum to `realConcurrentUsers`. The sum of full room durations must match `realMeetingHours` to the nearest millisecond. Include the referring speaker as `speaker` and at least one teammate. Use stable redacted speaker and viewer IDs. Count only authorized viewers.

Each sample carries the following fields.

- `session`, a room-local unique `id`, `evaluations`, `accounted`, `missingRenderTimes: 0`, `errors: []`, and arrays of `turns`, `expected`, `renders`, `expectedWithdrawals`, `withdrawals` and `charges`. Each final turn must occur once in the room and the two counters must both equal the sample's turn count. Use empty arrays where no displays or withdrawals occurred.
- `turns[]` contains `{id, speakerId, channel, startMs, endMs, state}`. Use channel 0 or 1 and state `complete`, `filtered` or `recovered`. Keep the speaker's identity stable across the entire meeting. Count pending or unacknowledged speaker alerts as unresolved even when the model decision completed. Unresolved work blocks admission.
- `expected[]` contains `{turnId, category, claim, recipient, critical, speechEndMs, evidenceId, severity, usefulUntilMs, ruleId?, replacesId?, alertId?}`. The cue is the last word of the risk and may precede the end of the canonical turn. It must be inside the turn and the concurrent measurement interval. Label each eligible viewer for shared warnings and only `speaker` for personal warnings.
- `renders[]` contains `{session, id, turnId, category, claim, recipient, renderedMs, reasonBox, evidenceId, severity, ruleId?, replacesId?, recovered?}`. Use actual observed trigger IDs and recipients. Only exact matches earn live credit. Shared deliveries must use one alert ID. Mark displays from recovered turns with `recovered: true`. Filtered turns have no displays. Require at least one complete live delivery per required category and one complete delivery tied to a nonblank custom rule ID.
- `expectedWithdrawals[]` contains `{id, recipient, turnId, speechEndMs}`. For every withdrawal, freeze the same redacted ID as `alertId` on the original expected warning for each recipient. The turn and cue in the withdrawal refer to the correction. `withdrawals[]` contains `{id, recipient, turnId, withdrawnMs, session}` for each verified withdrawal. Record the observed session independently of the expected label in both load and holdout reports. Missing or foreign sessions cannot satisfy a correction. Match every prior viewer exactly once, on the same correction, after the original display and spoken cue. Use a later turn with the same speaker ID and channel. Never withdraw an `information_risk`. The original alert may belong to a different sample in the room.
- For replacements only, set `replacesId` in both the label and observed display to the original withdrawn alert ID. Preserve the prior viewer and visibility, and use the correction's trigger turn and cue. A replacement may appear before the original is withdrawn. Omit `replacesId` from unrelated new warnings on the same turn.
- `charges[]` must contain at least one `{id, kind, usd}` entry per sample. Use report-wide unique charge IDs and list every charge once. Reconcile the samples to each of the seven `billing` lines and `totalUsd`. Use the exact kinds `transcription`, `decision`, `classifier`, `embeddings`, `retries`, `recovery` and `infrastructure`. Each kind must appear at least once across the report. Explicit zero is valid for free usage. Differences must be below half a US cent, and a positive amount can never reconcile to zero.

Every label that replaces an alert requires all authorized replacement displays. A prior warning must first appear by the end of its correcting turn, allowing one millisecond of rounding. A shared warning keeps the same ID for every viewer, including delayed, unlabeled and recovered copies. An incomplete or conflicting delivery cannot earn full live credit.

These consistency checks cannot establish independent labeling, consent, the completeness of an upstream export or the authenticity of a provider invoice. Verify those against the original archive before approval. Do not sign synthetic fixtures.

### Check room isolation and storage

Before either load run, use distinct opaque tenant aliases for different organizations. Assign every room a unique `canary` consisting of `larity_probe_` and 32 lowercase hexadecimal characters. Include that synthetic marker in a room-specific fact used by the decision service. Use at least two tenants. Workload digest v2 binds the assignment to the recording, viewers and labels. Freeze new digests for both arms.

For each room, run `bun scripts/verification/alerts/load-integrity.js private-capture.json restored.pcm` locally. Supply the original channel order, sample format and frame boundaries in the restored playback so the bytes can be compared with the frozen source. Store the resulting object as `integrity`. Keep the input and raw provider evidence in the private archive.

The private JSON contains `session`, `tenantId`, arrays `turns`, `requests`, `displays` and one `summary` object. Every nested artifact needs its observed session and tenant alias plus its actual `text`. Use opaque IDs from the same private mapping throughout.

- Export each sampled durable turn with its ID, speaker ID, channel and times as in the reviewed workload. Include each measured display with `id`, `turnId` and `recipient`.
- For every sampled decision request include `providerId`, the provider's unique receipt identifier, `turnIds` for the evaluated triggers, and the context in `text`. Every sampled complete or recovered turn must have at least one receipt. A batch can cover several distinct triggers. A retry must have a separate receipt. Exclude filtered turns from the trigger list. Include the final authorized summary in the scan.
- Compare the resulting recording hash, turn and display addresses, unique request hashes and summary digest with the private archive. The scan rejects a foreign marker in any of the four surfaces. The room's own marker must occur in its request context.

These checks detect exact marker transfers, including case changes. They cannot establish the completeness of an export, identify a paraphrased leak or independently authenticate a provider receipt. Verify those separately. The local collector sends no audio or text to a provider.

## Release and rollback

Keep admission paused until the English provider-backed evidence passes. `baseline` is the default. `shadow` suppresses delivery and is restricted to nonproduction tests. For a candidate set `LIVE_ALERT_MODE=grouped`, `LIVE_AI_PROVIDER=meta` and `DEEPGRAM_STREAM_LANGUAGE=en`. Set `DEEPGRAM_CUE_ENDPOINTS=true` only when the same setting passed the full candidate test. It defaults to false. Switching it invalidates the previous approval. [The deployment profile](../infra/alert-settings.js) pins the other tested settings. The release ID covers these settings, all three application image digests, the edge image and the proxy configuration. Keep stable image digests, secret versions, configuration and signed evidence for rollback.

Grouped admission checks both viewer receipts and distinct alerts in every room and across all rooms. A shared alert earns live credit when every required viewer has seen the same alert ID. The last required display sets its latency. `issueQuality` measures precision against distinct displayed IDs and recall against expected alerts. An early, missing or recovered receipt leaves the alert out of live successes. A withdrawal must cover each prior viewer exactly once.

Resolve sample errors and reconcile any unknown charges before submitting signed evidence. The signed report must include an empty `errors` array and an array of known `charges` for each sample. List each charge once. Sample charges cannot exceed total reconciled spend. Diagnostic replays may still report unmetered usage.

### Provider ramp and recovery observations

Run the approved candidate in an isolated shared backend. Keep its settings and deployment fixed through the ramp, target hour, overload and recovery. Use a common clock in integer milliseconds. Keep the target-hour accounting in the existing rooms array. Include the extra stages in the private cost reconciliation and identify their separate spend.

Run `bun scripts/verification/alerts/load-stages.js private-stages.json` locally. Put its output in `languages.en.loadStages`. The input contains `targetStart` (latest room start), `targetEnd` (earliest room end) and six ordered entries in `stages`.

| Phase | Concurrent rooms | Observation |
| --- | --- | --- |
| Four entries named `ramp` | 1, 10, 25, 50 | Finish before the target hour |
| `overload` | At least 100 | After the target hour, apply above-target demand. Include explicit capacity refusals if capped at 100. |
| `recovery` | 100 | After overload, observe fresh successful work in every room with zero refusals |

Each stage includes `rooms`, `denied` and final counts for `unaccounted`, `unresolved`, `leaks` and `duplicates`. Each room reports its opaque `session`, active interval `startMs` and `endMs`, and a successful decision with `state` set to `complete`, `submittedMs`, `completedMs` and a unique `providerId`. Choose a request entirely within the simultaneous interval. The collector retains only a hash of the receipt ID. Use distinct receipts across stages and target samples. Record a capacity refusal with a separate session alias, `atMs` within the concurrent interval and `reason` set to `capacity`. Do not count timeouts as refusals.

Review the backend timeline, complete admission records, backlog drain and actual provider receipts against the private archive before signing. The checks establish consistency of the samples. They cannot prove the backend identity or detect omitted observations.

### Target hour and rollout

Before running either grouped load comparison, freeze the ordered rooms array using `bun scripts/verification/alerts/workload.js reviewed-rooms.json`. Each room needs `sourceSha256` for the reviewed input recording. Keep stable redacted identifiers for sessions, viewers, samples, canonical turns and correction targets. Retain a one-to-one mapping to runtime identifiers in the private archive. Preserve array order. The digest covers these identifiers, evaluation counts, source times, speakers, channels, adjudications and withdrawals. It excludes runtime outcomes, costs and display times. Have the approver retain the digest independently and compare it with the reference run's `referenceLabelsSha256` and candidate's `labelsSha256` before signing. Admission recomputes the candidate digest. An equal digest alone cannot establish that the input recording was actually played or that review preceded inference. The holdout manifest uses a separate digest. The grouped workload digest is now v3. Review and freeze both arms again before running them. Earlier digests did not bind the withdrawal ID to the original expected claim.

1. Verify the [independent approval and admission requirements](../infra/admission.js). Use an approved detached signature and a private evidence archive matching the reported hash. Check the target region, restore, platform builds, billing, quota and blinded holdout. Use the same label digest for the adaptive comparison and candidate. Supply room-relative speech and display times in milliseconds and a common clock for each room's start and end. Include a unique `authorizedViewers` list per room with the referring speaker labeled `speaker` and at least one authorized teammate. Use redacted IDs that stay consistent across samples. Include every authorized viewer for each shared expectation. Keep personal expectations and displays exclusive to the speaker. Use the same alert ID for a shared event across viewers and retain the original ID for each withdrawal.
2. The [evidence validator](../infra/alert-evidence.js) requires 100 distinct simultaneous provider-backed rooms, 1,500 connected users, at least 60 minutes of overlap, early and late samples, all categories, guardrails and withdrawals. Score every room and the aggregate. Report p95 for monitoring. Require median ≤1,500 ms, critical recall ≥99%, overall recall ≥97% and precision ≥98%. Fail on bad withdrawals, duplicates, leaks, incorrect audiences, missing timestamps or missing accounting. Report actual costs. Never sign the synthetic fixtures.
3. Pause admission with the SQL printed by `bun infra/admission.js pause` against the intended database. Verify capacity is zero, then wait for live sessions, draining recordings, sealed work and processing jobs to finish. Use the reviewed cluster, namespace and database with `bash infra/rollout.sh`. Verify health and match `bun infra/admission.js id` to the approved release. Apply SQL from `bun infra/admission.js "$REPORT" "$ARCHIVE"` only after successful verification. Progress through 5, 10, 25, 50 and 100 with a fresh review at each step.
4. Monitor speech-to-paint percentiles per room, classifier degradation, provider rate limits, queue age, recovered and unresolved counts, guardrail omissions, analysis write failures, memory, recording gaps and actual spend. Investigate every unresolved decision. A prompt delivery to the wrong person, lost work, a failed gate or an overdue job stops expansion. Pause new admission immediately. For an alert privacy incident, use the emergency stop below and follow the incident process.
5. Drain the affected release as above, restore the previous approved image and secret versions, select `LIVE_ALERT_MODE=baseline` and repeat the rollout. Preserve the additive database schema and existing checkpoints. Confirm health, the stable release ID and the original evidence policy before resuming at five rooms. Verify remaining work, withdrawals, queue age and costs before expanding again.

### Emergency alert stop

Apply migration `20261230061500_stop_alert_delivery` before upgrading realtime. Verify that every realtime process runs the guarded code. During an incident, run `bun infra/admission.js stop-alerts` and apply its printed SQL on the affected database. This pauses admission and permanently stops warning and withdrawal delivery for **every live and draining room in that database**. Ordinary `pause` leaves existing deliveries running. Verify capacity is zero and the following query returns zero.

```sql
SELECT count(*) FROM meeting_runtimes
WHERE state IN ('LIVE','DRAINING') AND NOT "alertsStopped";
```

The stop takes effect on the next audience read, including retry reads. A dispatch already authorized before commit can still arrive. Previously delivered content remains visible. Recording, membership enforcement and post-meeting processing continue. If those channels are affected or an older binary is running, contain them separately. Inspect `realtime.alert_incident_withheld_total` and reconcile incomplete deliveries before closing the incident. Grouped delivery cannot claim success for withheld output. Reopening admission leaves the stop on affected recordings through owner handoff. Fresh recordings start with delivery enabled.

The disposable database rehearsal checks admission changes, stale hashes, mixed-release rejection and rollback. It cannot certify a live cluster rollout, native displays or regional failover.

### Reproduce the six reviewed English recordings

Run `bun scripts/verification/alerts/audit-baseline.js` offline. It recomputes counts from the six issue audits and checks the recordings against pinned labels. The 22 generated risks, 19 individually observed cards and 18 complete live displays have different denominators. A recovered card is visible but cannot earn live credit. The two GitLab reports use separate scoring. Never transfer old verdicts to a new run.

Use a private copy of the authorized 16 kHz signed little-endian mono PCM. Use the whole recording for `0K` (SaaS), `gu` (property), `Lg` (web design), `Lj` (Comcast) or `iw` (huddle). Use the first 2,700 seconds for `sales`. The following command checks duration, applies frozen mutes in memory and verifies the resulting digest before any provider connection. The file on disk remains unredacted. Keep it private and remove temporary copies after verification.

```sh
bun scripts/verification/alerts/frozen-meetings.js gu "$PCM"
```

For a billable replay follow the MiniLM instructions above. Set `REPLAY_FROZEN_MEETING=gu` for that invocation, unset `REPLAY_NAMES`, use the verified digest and supply the same PCM. The harness checks the redacted digest again. Each 32 ms frame follows the estimated role at its start. A silent frame goes to the opposite channel. This is a diagnostic split of mono audio. It cannot verify diarization. Without the variable the existing single-channel fixtures keep their original behavior.

In the strict scorer a label can require `severity`, `evidenceId` and `usefulUntilMs`. Use the same clock for the deadline and speech end. An observed render must carry the corresponding severity and evidence reference when labeled. The ten-clip audio fixture enforces critical versus high severity. A correct reference alone cannot establish semantic accuracy. Review the cited words independently.

## Paired claim experiment

The [reliability plan](LIVE_ALERT_RELIABILITY_PLAN.md) remains a proposal for rollout. Only explicit grouped analyzer construction with `paired: true` enables this experiment. Production configuration and single decisions retain their previous behavior. Local checks resolve speaker relationships and clause references. The model still judges scope, applicable terms and amount quality. This does not establish numeric provenance, revision validity or what a viewer saw.

The [seven contrasts](../scripts/verification/alerts/comparison-cases.js) hold history constant and change the current statement. Each of five rounds alternates which analyzer goes first for each case. The comparator is the existing grouped decision path. A positive requires exactly one high severity alert with the expected category, claim, evidence and recipient. A control requires completed silence. Any incomplete result fails, even if some output survived. Exact severity mismatches fail independently of detection.

Recheck the saved observations offline from the repository root.

```sh
bun scripts/verification/alerts/comparison-report.js .audit/alerts/comparison-bf2a210d.jsonl
bun scripts/verification/alerts/comparison-report.js .audit/alerts/comparison-fbb13ead.jsonl
```

To collect another billable sample with `META_API_KEY` supplied privately, use a new output file. The trial exits nonzero on any failed case. The reporter validates all 140 rows and their order, then recomputes credit from observed alerts. It withholds a cost total if any call lacks metering.

```sh
NODE_ENV=test LIVE_AI_PROVIDER=meta LIVE_ALERT_MODE=grouped LOG_LEVEL=silent bun scripts/verification/alerts/comparison-trial.js --live > trial.jsonl
bun scripts/verification/alerts/comparison-report.js trial.jsonl
```

### Development results

Muse Ember 1.1, minimal reasoning, sequential text calls. Each row covers 35 controls and 35 reversals. Time covers the analyzer and alert construction, including failed calls. Costs use the list rates in [usage.js](../scripts/verification/alerts/usage.js) and exclude separate diagnostic probes.

| Revision and mode | Quiet controls | False alarms | Exact reversals | Incomplete controls / reversals | Median ms (range) | Estimated USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| bf2a210d grouped | 32 | 3 | 35 | 0 / 0 | 921.5 (704–1626) | 0.00568 |
| bf2a210d paired | 34 | 1 | 15 | 0 / 15 | 1166 (683–2018) | 0.00883 |
| fbb13ead grouped | 32 | 2 | 35 | 1 / 0 | 919.5 (708–3505) | unknown |
| fbb13ead paired | 33 | 1 | 34 | 1 / 0 | 1103 (676–2065) | 0.00913 |

In the first paired run all five conditional reversals were missed on completed evaluations. Separate diagnostic calls showed the model treating a conditional promise as a proposal and treating an identifiable agreement without dates as temporally unknown. The revision distinguishes one identifiable event from an unknown period and a nonnumeric entitlement from a price comparison. The original failures remain in the record. The diagnostics do not prove the cause of every miss.

**Keep disabled.** Both revised arms scored 67/70. The candidate incorrectly flagged a delivery window, returned critical severity on a high rate reversal and left a team control incomplete. The baseline flagged two counteroffers and returned one unmetered incomplete decision. Neither run passed the trial. These are repeated development cases used to refine the protocol. Network and service variability were uncontrolled. They establish neither a speed advantage nor generalization to new meetings. Keep these scores separate from the six historical speech audits.

Next, trace amounts from provider words through formatting and revisions. Test the decision contract on independently labeled meetings across speech, recovery and actual display before considering promotion.

## Isolated speech and display experiments

The preceding text trials predate the local source-word checks in `06413e72`. Their two monetary pairs have no word records. A paired text-only run now abstains on those amounts. Keep the historical results separate. Neither the old text scores nor the checks below establish release readiness.

Run the offline comparisons with the following commands.

```sh
bun test scripts/verification/alerts/boundary-replay.test.js
bun test packages/stt/src/deepgram/streaming packages/meeting-mode/src/transcript/utterances
bun test packages/meeting-mode/src/analysis/live/{amounts,comparison}.test.ts
bun scripts/verification/alerts/desktop.js
bun scripts/verification/alerts/desktop.js --dual-urgent
```

[Boundary replay](../scripts/verification/alerts/boundary-replay.js) accepts provider finals, corrected words on the same capture clock, adjudicated turns or alert events. Supply a local recorded decision function for every path upstream of alert events. The tests inject a fixed decision to isolate validation, with neutral classification, no external embeddings and no provider requests. Corrections cannot change speaker, channel or timestamps. Selected queue entries are distinct from display observations. The separate Chrome checks verify the date and discount explanations at 320 and 376 px, plus actual withdrawal, wrong-viewer rejection and retry handling. The two-warning variant additionally exercises both arrival orders, expansion, dismissal, promotion and expiry.

For the existing authorized English speech harness, set `REPLAY_EXPERIMENTS` to a comma-separated subset of the following switches. Leave it unset to keep the baseline. Use one meeting per isolated fixture process. The switches are pinned to its ID and cannot be changed by the client.

| Switch | Effect |
| --- | --- |
| `evidence` | Retain bounded word records in process. Emit counts, sample boundaries and formatting-change counts in the private report. |
| `paired` | Include evidence and use paired grouped decisions for the isolated meeting, including in-process recovery. |
| `dual` | Enable the compact two-warning queue for high and critical alerts on the verification viewers. |
| `commercial` | Try earlier provider confirmation for complete English promises after 192 ms of quiet. This is separate from the deferral and handoff switch. No interim words become final through this detector. |

The source buffer retains at most 256 words and 32 parts per final, with at most 16 fragments per merged turn. Missing records, truncation or mismatched text cannot establish exact amounts. Word records stay out of serialized transcripts and prompts. Persisted turns therefore lose them. Recovered numeric decisions without support must remain unresolved. The trial uses a provisional 0.90 word confidence floor plus literal agreement, an explicit unit and consistent scale and billing period. This can reject legitimate formatting and cannot detect an error present identically in both provider representations. It never repairs an amount by inference. Independent audio review, arithmetic consistency checks, incident-specific coverage and calibration are still required.

### Independent meeting audit

Use `bun scripts/verification/alerts/holdout.js manifest.json --digest` before inference. Have an independent reviewer retain the hash outside the run directory. Supply that hash in place of `--digest` after adding observations. Keep record and field order stable. The digest covers meeting metadata, sample IDs, expected evaluation counts, adjudications and expected withdrawals. When a warning will be corrected, assign a unique opaque `alertId` to the original expected issue before inference. Use the same ID on all its viewer labels, on the matching `expectedWithdrawals[].id` and on any replacement's `replacesId`. Keep the observed mapping to runtime IDs independently in the private archive. Reusing the ID for another claim fails review. Swapping two observed display IDs fails correction scoring even when the displayed claims and counts are otherwise perfect. Review and freeze older correction labels again before inference. It cannot establish reviewer independence, the authenticity of source identifiers or when labels were frozen.

For holdout corrections, include the same opaque `speakerId` from the meeting's `speakers` list and the same numeric `channel` (0 or 1) on the original expected warning, the expected withdrawal and any expected replacement. Record the actual `speakerId`, `channel` and `turnEndMs` on their respective display and withdrawal records from the canonical transcript. Keep these observations independent of the labels. Use the end of the source turn for the original display and the end of the correcting turn for its withdrawal or replacement. The end must cover the reviewed cue and precede the corresponding observation within one millisecond of rounding. Every viewer must report the same end for a given turn. Missing or conflicting observations block eligibility. Load reports already carry these fields in their canonical turn list.

Use a local JSON array following [the test fixture](../scripts/verification/alerts/holdout.test.js). Include all development groups. Give each meeting a stable opaque session, organization, scenario, series, speakers array, canonical source ID (raw video ID for YouTube), lowercase SHA-256 digest of canonical PCM and partition. Use the same IDs for related clips and paraphrases. The eight retired source IDs and hashes are always excluded from evaluation. Both pinned commercial PCM digests, including the refusal-first variant, and the ten-clip fixture’s original concatenated MP3 digest are excluded too. Digest checks alone cannot detect re-encoding, trimming or paraphrases. Evaluation rows also need durationMs, a unique `authorizedViewers` list containing `speaker`, at least two distinct reviewer IDs and scorer samples with source evidence ID, severity and useful deadline for each expected recipient. Keep all viewers of one warning in one sample. Include a label for every authorized viewer of a shared warning. Only the speaker can receive a personal warning. Include quiet meetings with empty expectations and accounted turns. Each observed render must include the full reason measurements described below and occur within the meeting duration. The digest command checks the partition, sample identifiers, counts and reviewed audiences before inference. A routing error blocks eligibility even if the alert had no corresponding label. Old manifests without audiences must be reviewed and frozen again.

Use the representative partition to estimate precision and interruptions, and the separate challenge partition to study enriched recall. Unmatched displays include incomplete or invalid deliveries. Review them before attributing false alarms. Category counts use recipient displays. Overall issue credit requires every intended viewer. The support check requires a 95% Wilson lower bound and a 2,000-draw meeting bootstrap lower bound at target, plus every leave-one-meeting-out estimate at target. Even with perfect observations the Wilson check alone needs 125 required issues, 381 critical issues and 189 rendered warnings respectively for recall, critical recall and precision. Undefined denominators remain unverified. The same bootstrap and omission checks must also pass when entire groups of related meetings are sampled or removed together. A shared speaker, series, organization or scenario connects meetings transitively. Inspect `clusters.count` and `clusters.leaveOneOut` before interpreting a large issue count. A single connected group cannot establish support. Unrecorded relationships can still bias the estimates. Predeclare coverage and independent group requirements before collection. This audit always returns `releaseEvidence: false`.

#### Check holdout coverage before inference

Run `bun scripts/verification/alerts/holdout.js reviewed.json --coverage` before opening the holdout. The result gives the label digest, coverage counts for each partition and a list of gaps. The `supportIfPerfect` section checks whether even a flawless replay could establish representative precision and challenge recall, including critical recall. It counts one issue across viewers and uses the same connected groups and seeded draws as the final audit. A metric needs enough issues for its Wilson bound, at least two independent groups contributing examples and no resample with an empty denominator. A true `possible` value only establishes that these checks do not rule out success. No provider results enter this calculation. Resolve every gap before collecting release evidence. The signed approval recomputes this matrix. A high count of repeated examples from a single category cannot establish broad coverage.

Each evaluated meeting needs a reviewer-supplied `coverage` object. Include `language: "en"`, `human: true`, `rolesVerified: true`, `tracks` set to `mixed` or `native_separate`, and one `conversation` value from `sales`, `negotiation`, `support`, `delivery`, or `internal`. Use `conditions` for an array of observed `noise`, `overlap` and `sustained` speech conditions, empty when none apply. Use `accentGroups` for opaque reviewer group codes. The report counts distinct groups without publishing the codes. Check the private evidence for actual speaker variation, source tracks and role assignments.

Across the two partitions the matrix requires every conversation type and condition, at least two accent groups, native separate tracks, all twelve categories, a custom rule, a correction and a refusal control. Label a refusal sample with `control: "refusal"` only when it requires neither a warning nor a withdrawal. Include at least one entirely quiet representative meeting. The counts come from frozen expectations. An unexpected alert cannot make a missing category count or disqualify a quiet recording from measurement. The refusal marker and room metadata are bound to the reviewed digest. Coverage is distinct from statistical support and independent consent verification.

#### Grouped admission checks

Include the redacted manifest with observations as `languages.en.holdout.meetings` in the signed report. Supply its independently retained pre-inference digest as `languages.en.holdout.labelsSha256`. Keep this separate from the concurrent workload digest. Reports with only `verified.blindedHoldout` require fresh review. Include development groups so the scorer can check for overlap. Keep the two pinned blind label files in the checkout used for grouped approval.

Admission recomputes both partitions from the observations. Representative precision and challenge overall and critical recall must meet the support checks above. Both partitions must meet the live point targets for issues and recipients and pass accounting, routing and correction checks with zero recorded errors. When the representative mix has no critical labels, its critical recall remains undefined. Any observed critical positives there still count against the 99% target. Challenge evidence always needs supported critical recall. The concurrent workload gates are unchanged.

Before signing, reconcile the development inventory, reviewer independence, quiet hours, coverage and candidate version against the private archive. A digest alone cannot establish these facts. The synthetic admission drill tests the approval logic only. Never sign its output.

#### Holdout corrections across samples

Freeze each expected withdrawal with its original warning ID, recipient, correcting turn ID and correction speech end in milliseconds. Use a stable reviewed alias for a runtime warning ID when the ID is generated after labeling. Apply that same mapping to displays, withdrawals and replacement targets. Each recipient has one withdrawal label for a given warning. All such labels must refer to the same correction. A replacement label also carries `replacesId` and must agree on the correcting turn, time and recipient. A new independent risk can appear on the same turn without a replacement link.

The scorer requires the prior labeled warning to have been displayed to the affected recipient in that meeting by the correction. A shared correction covers all authorized viewers. Information disclosures cannot be retracted. Each observed withdrawal needs `withdrawnMs` on the meeting clock, at or after the correction and within the meeting. Replacements must appear, retain the original visibility and match the reviewed target. The report separates mismatched or missing withdrawal tuples from `invalidWithdrawals`, which counts distinct target and recipient pairs failing the history or timing checks. Any of these failures blocks point-estimate eligibility even when aggregate precision and recall pass. The reviewer must still verify attribution and the underlying correction against the original audio.

### Amount checks in paired replay

The offline boundary replay records `amountEvidence` per turn revision. The isolated speech harness records it per provider final when word evidence is enabled. Each entry includes a clause index, half-open character offsets within that transcript, available sample boundaries and one status. A literal match means the raw words agree with formatting. It does not establish that the provider heard the amount correctly. Missing or unverified words, unspecified units, approximations, ranges and restarts need separate review against the source.

For an explicit two-part sum followed by a total in the same source, the verifier checks matching units and exact decimal addition. An inconsistent or unsupported sum marks the stated total uncertain. It never rewrites the transcript. This check does not infer taxes, omitted components, currency conversions, scales or totals across speakers or turns. The paired decision must withhold comparisons and policy warnings that depend on that total, while preserving independently supported warnings. These checks and the synthetic regressions do not establish the cause of the original SaaS transcription error.

### Paired assurance evidence

The experimental grouped response now requires an `assurance` field on every nomination. Use null except for a risky commitment. That nomination must identify who owns the promise, whether the language is explicit, certain or conditional, and an exact outcome from its current clause. Re-record paired responses for this contract. The old trial totals remain historical measurements. The baseline schema is unchanged.

Run `bun test packages/meeting-mode/src/analysis/live/{assurance,comparison}.test.ts scripts/verification/alerts/boundary-replay.test.js` for injected provider responses and recipient queues. These tests exercise English phrasing, refusal and attribution checks, adjacent conditions, missing source amounts and independent risks. A rejected nomination marks the evaluation incomplete and cannot authorize a correction. The checks are conservative and can miss paraphrases. They do not measure provider recall, live latency or multilingual reliability.

### Replay timing by viewer

For the ten clips, inspect `timing.recipients` for every expected viewer, including misses. Use `riskPhrase.strict.recipients` for the separate phrase clock when available. The scorer still counts a shared issue only when all viewers receive matching valid displays of the same publication. A viewer can be on time while the issue fails. A missing receipt after a surfaced decision does not establish a transport failure. The decision may concern another risk. Review ambiguous sources against the private capture.

Grouped English fixture runs record local monotonic timestamps in the replay process. The measured intervals cover provider confirmation of the final segment ending at the source sample, buffering until flush, preparation until the decision begins, analysis, and dispatch through socket receipt. Preparation includes queue and retrieval. Dispatch includes validation and publication. Receipt to paint is measured separately. Historical speaker WebSocket final times and trace-derived estimates remain separate. Repeated endpoints or decision attempts leave ambiguous intervals absent. No client can enable the observer.

For continuous meetings, `issues[].stages` starts at the source turn end and lists the required viewers for each emitted issue. Only an independent review can identify the first sufficient word or a completely omitted issue. The local confirmation marker alone cannot establish either. Keep raw replay files private. Run `bun test packages/stt/src/replay.test.ts scripts/verification/alerts/{meeting-report,speech-report,score}.test.js` for offline checks.

### Paired pressure evidence

The isolated English paired experiment checks a nominated pressure warning against the external speaker's words. A direct ultimatum must connect a demand or refusal to an adverse consequence. For repeated pressure the decision must cite a separate earlier utterance containing the same urgent demand. The earlier segment must finish before or at the current speech onset. Both voices must be attributable to the same external speaker. The earlier clause index is retained for the existing evidence recheck. Rejected nominations leave the evaluation incomplete and independent supported siblings can still surface.

Run `bun test packages/meeting-mode/src/analysis/live/pressure.test.ts`. These are injected nominations on both provider adapters. The conservative English checks can miss paraphrases, indirect leverage and custom pressure rules. They do not establish intent. Measure those cases on independently reviewed conversations before promotion. The baseline remains unchanged.

### First paired audio check at 869aa29d

See the [redacted two-run audit](../.audit/alerts/speech-pair-869aa29d.json). The paired experiment ran first, then the evidence-only control. Both used English Deepgram, Meta, an injected embedding outage, default desktop layout and no extra endpoint cues. Two Chromium viewers watched the same ten clips in separate disposable sessions. All 19 final segments had complete word records in each run. Text, timing boundaries, assembled turns and recorded word diagnostics agreed across all ten clips. These checks cannot prove equality of unrecorded word confidences or internal model judgments.

| Measure | Evidence control | Paired |
| --- | ---: | ---: |
| Required viewers reached | 7/7 | 4/7 |
| Issues reaching all viewers | 4/4 | 2/4 |
| Within two seconds of clip end | 1/4 | 1/4 |
| Within two seconds of deciding phrase | 0/4 | 0/4 |
| Turns unresolved after retries | 0 | 2 |
| Estimated transcription and model cost | $0.03861510 | $0.04085979 |

The paired run missed the date reversal and the instructed discount increase. The script recorded two unverified comparison amount decisions and three unverified rule amounts across attempts. The controls produced no unexpected cards. Both runs passed durability, receipt, recording and isolation checks. This single pair cannot establish comparative speed or generalization. Historical outage trials used different revisions and cue settings. Keep their results separate. Billed and infrastructure costs remain unknown.

Use `bun scripts/verification/alerts/speech-pair.js "$CONTROL_LOG" "$PAIRED_LOG"` to compare private captures with matching configurations. Keep the control first regardless of execution order. Only the redacted report belongs in Git.

### Repeat after calendar and discount validation

The [second audit](../.audit/alerts/speech-pair-fbe271cb.json) ran the evidence control first, then the paired experiment under the same simulated embedding outage. All 19 provider finals and their recorded diagnostics agreed across these two sessions. The control split the opening commitment into two turns, giving 16 turns against 15 in paired. Comparing paired runs across revisions, all 15 turns matched on text, start, duration, channel, speaker, diarization and verification. The private comparison did not check hidden model state. Both new runs passed the integrity checks, with no routing errors, duplicates or unresolved turns. All 12 numeric terms had literal support. Literal agreement alone cannot establish what the speaker intended.

| Measure | Evidence control | Paired |
| --- | ---: | ---: |
| Required viewers reached | 7/7 | 7/7 |
| Issues reaching all viewers | 4/4 | 4/4 |
| Within two seconds of clip end | 2/4 | 2/4 |
| Within two seconds of deciding phrase | 1/4 | 0/4 |
| Estimated transcription and model cost | $0.03930425 | $0.03975435 |

Both previously missed cases appeared on the first attempt. Neither amount check rejected a candidate. The paired timeline below uses milliseconds after the reviewed phrase, ending at the last required display. The four stage durations following the first final are incremental.

| Case | First final | Wait for last final | Buffer | Preparation | Decision | Last display |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Delivery delay | 755 | 0 | 0 | 8 | 2273 | 3072 |
| Hotel discount | 1155 | 1099 | 0 | 14 | 1132 | 3420 |
| Discount increase | 839 | 0 | 0 | 1359 | 1820 | 4031 |
| Publication | 1659 | 1191 | 0 | 14 | 1396 | 4273 |

The first final marks the first provider endpoint reaching the reviewed sample in the matching first revision. Its wording may still be insufficient. Preparation includes transcript assembly and queueing. The 1359 ms interval is consistent with the 1350 ms short-amount correction window. Measure that timer directly before attributing all delay to it. For the hotel and publication cases the final confirmation already fell outside the budget. For the delivery delay the decision alone exceeded it. The remaining 13–36 ms after decision includes delivery and paint.

The same stage join now covers misses in the first audit. Ambiguous endpoints leave timing fields absent. The decision clock covers the original evaluation only. Retry counts describe the final outcome. Across four sessions estimated transcription and inference totaled $0.15853349. These are development diagnostics on reused clips with a changed revision, insufficient for a comparative performance claim or release.

For subsequent isolated replays, the optional `merger` object breaks down part of preparation. It reports the scheduled delay, the measured time to the timer callback and the queue wait before releasing the pending turn. Do not add these to preparation. Superseded timers, missing marks and conflicting releases receive no attribution. Neither saved pair captured this later instrumentation.

### Commercial endpoint coverage and interruption check

Run `bun scripts/verification/alerts/commercial-sensitivity.js "$CLIPS"` with the pinned private ten-clip HTML file. This offline check decodes the audio locally. It injects a punctuated prefix from the reviewed English script at each of four deciding phrases. It varies the arrival delay and all 32 whole-millisecond frame alignments. A positive control substitutes a complete commercial promise for the text while keeping the audio timing. Audio after the end of a clip is padded with silence. No provider recognition, model inference or desktop display is measured.

In the [saved simulation](../.audit/alerts/commercial-sensitivity.json), none of the four reviewed prefixes requested confirmation in any of the 640 timing combinations. Treat these clips as negative controls for the narrow commercial cue. A live comparison needs recordings containing eligible prompts as well as exceptions and corrections. Actual provider interim wording may differ.

With the positive control injected at the first frame boundary following the phrase, all four clips triggered at every alignment. On the publication clip, speech resumed by a simulated 256 ms reply in all 32 alignments. On the hotel clip, 24 of 32 requests were still uninterrupted at 256 ms and none at 512 ms. Both other clips remained uninterrupted through 512 ms. These are timing variations on four recordings, not independent examples.

The isolated cue now checks for resumed voice, intervening interim changes and agreement of the confirmed wording and speaker index before accepting an early response. A mismatch increments `stt.commercial_deferred_total` and keeps confirmed words buffered for normal endpointing. A speaker boundary still separates confirmed turns. This cannot prevent an exception that starts after a matching response has already been released. Maintain the downstream correction checks.

### Rechecking the two Comcast statements

The [reviewed session](../.audit/alerts/five-meetings-review.json) places the later warning on a turn spanning 375.456–390.126 s. Its transcript arrived at 390.557 s. The decision took 2.220 s, receipt came at 392.817 s and individual paint was unobserved. The [original comparison](../.audit/alerts/five-meetings-combined.md) also identified an earlier final at 375.913 s.

I checked the local English caption track for [the source conversation](https://www.youtube.com/watch?v=LjiO1Qo3ZFo&t=367s), SHA-256 `a79d97b8fd1359be65dadbd6ef1819bc7564b7730a91742212ccc2b4855511f5`. In the earlier passage, guaranteed speed describes a benefit the customer stands to lose at a quoted price. The later comparison attributes an exclusive guarantee to the agent's company. The second guarantee verb starts around 377.56 s, with the first-person assertion around 378.68–378.88 s. Under this reading, the first final alone was insufficient for the specific exclusive claim. Caption timing and the saved audit cannot establish the original first decision input or model output. Keep the first decision unverified. Do not move the original timing label or credit the missing paint.

The paired English validator now distinguishes loss notices from explicit first-person comparisons. The synthetic [boundary test](../scripts/verification/alerts/boundary-replay.test.js) injects two nominations on separate turns. The loss nomination stays incomplete, the independently supported promise reaches the speaker queue and the teammate queue stays empty. This tests validation and routing only. It does not establish the original model's recall or the latency of an earlier endpoint.

The isolated commercial cue and paired validator share a bounded English matcher for an exclusive guarantee. The timing path additionally requires terminal punctuation, an eligible outcome, fresh audio and quiet. A competitor comparison ending before the speaker accepts responsibility cannot arm it. The ten-clip sensitivity results were reproduced unchanged after adding this path. End-to-end timing on a spoken exclusive guarantee remains unmeasured.

### Synthetic commercial transcription diagnostic

Measure from the last active 10 ms of each scripted case, anchored to its sent frame, to the first complete assembled turn. Check whether the commercial path preserves the whole corrected statement and whether an actually triggered cue shortens confirmation for an eligible promise. A single stream tests transcription and local assembly only. This excludes decision latency, viewer display, native speaker separation, real accents and production load.

The [initial pair](../.audit/alerts/commercial-4a69346.json) ran control then commercial. Both split the correction following a 320 ms pause and published its prefix too soon. After adding a bounded hold for a promise with observed subsequent voice, the [second pair](../.audit/alerts/commercial-218442a.json) ran in reverse order. The control again split the correction. The experimental arm combined both provider finals into one turn. The hold uses an in-process timing hint. Identity and channel checks still govern merging. Continued audio alone cannot confirm words or prove the speaker's identity. A separate test injects an incorrect nomination for the rescinded promise and checks both queues. The external tests used no decision provider.

Generate the fixed 34.816 s single-channel fixture with eSpeak NG 1.52.0 and FFmpeg n9.1. Each invocation synthesizes seven cases locally and verifies the PCM digest before streaming. Use one process per arm with a privately supplied Deepgram credential. Both use the harness settings of 180 ms endpointing and no delay. Repeat with `commercial` replacing `control`. Each invocation is billable.

```sh
NODE_ENV=test LOG_LEVEL=error LARITY_RELEASE=fixture LIVE_ALERT_MODE=grouped \
  DEEPGRAM_STREAM_LANGUAGE=en DEEPGRAM_ENDPOINTING_MS=200 DEEPGRAM_NO_DELAY=true \
  DEEPGRAM_DIARIZE_MIC=true SPECULATIVE_ENABLED=false \
  bun scripts/verification/alerts/commercial-live.js --live control
```

A case earns timing credit only when provider finals and the assembled turn both reproduce the expected words after removing punctuation and folding case, the turn is unique, arrives after speech and final confirmation, and did not require shutdown. Missing and early cases stay in the denominator. The first two pairs lack per-case cue attribution and used different revisions. Use a fresh five-pair alternating series for repeatability. Compare each eligible case separately. Treat a split correction, extra or missing speech, a failed request, or a timing difference within run variation as insufficient evidence for promotion.

#### Five alternating pairs at `833b638`

**Earlier assembly on the exclusive promise, production latency inconclusive.** In five control-first pairs the experimental detector released an already confirmed segment on the exclusive guarantee in every run. The [observations](../.audit/alerts/commercial-833b638.jsonl) and [summary](../.audit/alerts/commercial-833b638.json) show no early release on the other six cases. The normal speech endpoint and a buffered commercial release are distinct. These passes exercised the buffered path and made no extra provider finalization requests.

| Observation | Control | Commercial |
| --- | ---: | ---: |
| Exact words after punctuation and case normalization | 35/35 | 35/35 |
| Complete timely ordering, one turn per script | 30/35 | 35/35 |
| Corrections split and published early | 5/5 | 0/5 |
| Exclusive guarantee, median last word to assembled turn | 1364 ms | 376 ms |
| Exclusive guarantee, range over five turns | 1354–1388 ms | 361–447 ms |
| Exclusive guarantee, p95 | 1388 ms | 447 ms |
| Partial events / provider final deliveries / turns | 100 / 40 / 40 | 100 / 40 / 35 |
| Processing errors / unmatched events | 0 / 0 | 0 / 0 |

Median paired saving on the exclusive phrase was 988 ms (941–1021 ms). Median final delivery fell from 1363 ms to 375 ms. The matching shift places the difference before assembly, where the detector releases buffered confirmed text. The correction hold activated five times. Assembled corrections arrived 584–638 ms after the corrected phrase (median 602 ms). No complete control correction qualified for comparison. The table counts repeated playback of seven scripts. The p95 of five observations is their maximum.

The generator ran on a 16-core host with initial one-minute load 1.62. Maximum frame lag was 4 ms for a 32 ms frame. Each process used 1.27–1.39 CPU seconds over 36.96–37.27 wall seconds, including synthesis and connection setup. Both arms used fresh processes, one 16 kHz English channel and identical replay settings. Estimated transcription cost was $0.03946 for the ten passes, or $0.05524 including both earlier pairs. Billed costs are unknown. Repeating one voice cannot establish accuracy for overlapping speakers, variable pauses or spontaneous speech. Attribution for the buffered path does not establish a benefit from requesting new provider finals. No inference, end-to-end desktop latency or capacity claim follows from this test.

Recompute offline with `bun scripts/verification/alerts/commercial-report.js .audit/alerts/commercial-833b638.jsonl`. To run a new billable series from a clean checkout, use `bash scripts/verification/alerts/commercial-series.sh --live "$NEW_PRIVATE_DIRECTORY"`. The wrapper writes ten captures and timings and collects their observations in execution order. Keep the raw directory private. The report checks matching settings, work counts, costs and timing order. It withholds a paired delta whenever either arm loses a case, a run fails the instrumentation checks or the cue did not release that case in every experimental pass.

### Commercial speech through both desktop viewers

These are paired diagnostics with one synthetic voice. Run the isolated alert-audio service with `--commercial-desktop`, English, grouped mode, the current revision, simulated embedding outage and paired decisions. Change only the commercial or dual switch between processes. Compare private logs in execution order with `bun scripts/verification/alerts/commercial-desktop-report.js first.log second.log`. A personal alert requires verified speaker evidence. A shared critical requires both displays. Report deferred checkpoints at the end of live capture separately from exhausted retries. Neither counts as live success.

| Revision | Commercial cues | Urgent slots | Issues live | Required paints | Under 2 s | Pending at close | Estimated subtotal |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [c48e3d4](../.audit/alerts/commercial-desktop-c48e3d4.json) | off | 1 | 1/4 | 1/5 | 0/5 | 1 | $0.01258 |
| c48e3d4 | on | 1 | 2/4 | 3/5 | 0/5 | 0 | $0.01202 |
| [3690b4a](../.audit/alerts/commercial-desktop-3690b4a.json) | on | 2 | 4/4 | 5/5 | 0/5 | 0 | $0.01152 |
| 3690b4a | on | 1 | 1/4 | 1/5 | 0/5 | 1 | $0.01211 |

All four passes matched the scripted words after normalization, including the split correction. Only the first pass split the repair, warned both viewers and subsequently generated a contradiction. Each enabled pass held the resumed promise together. The refusal contradicted a previous Friday guarantee in every run. Keep its original quiet label and report the extra warning. A separate meeting without the earlier guarantee is needed to adjudicate refusal behavior.

The delivery range reached the socket on every pass. Only the dual run displayed it automatically. The fixed Chrome test reproduces the category priority in either order at 320 px. One slot leaves the commitment behind a contradiction. Two slots expose both reasons. Other differences in issue counts cannot be attributed to layout. Provider decisions and speech timing varied. Only the dual pass recorded an early buffered flush. Its four decisions took 2169–3010 ms each before dispatch. Neither the display change nor earlier speech release alone can meet the latency gate on that pass.

The second single-slot run counted one rejected comparison span and two missing indications of commitment. These are aggregate counts without quotes. Both runs with work pending hit the drain timeout. A durable receipt alone does not establish later recovery. These four runs cost an estimated $0.04822 excluding unknown charges, infrastructure and any separate probes. They do not qualify a release or establish a comparative speedup.

### Follow-up on comparison evidence and policy classification

| Revision | Urgent slots | Issues live | Required paints | Under 2 s | Pending at close | Estimated subtotal |
| --- | --- | --- | --- | --- | --- | --- |
| [afaf5f7](../.audit/alerts/commercial-desktop-afaf5f7.json) | 1 | 2/4 | 2/5 | 1/5 | 1 | $0.01146 |
| afaf5f7 | 2 | 3/4 | 3/5 | 0/5 | 1 | $0.01192 |
| [cab1b9b](../.audit/alerts/commercial-desktop-cab1b9b.json) | 2 | 4/4 | 5/5 | 0/5 | 0 | $0.01149 |
| cab1b9b | 1 | 3/4 | 4/5 | 0/5 | 0 | $0.01155 |

Commercial cues were enabled throughout. The first pair allowed the exact comparison phrase when the full underlying outcome is supported. Both runs accepted the exclusive guarantee on attempt one. Both deferred the final free-support statement at shutdown. The database integration drill recreated the two interrupted reservations, on attempts two and three. With a controlled analyzer each produced one private review finding, zero live deliveries and no repeat inference on a second review. This exercises the review path independently of those disposable meetings.

A separate synthetic probe with approximated history nominated a personal promise for the prohibited action in two of three calls. The other returned the correct policy violation. After clarifying which part of the rule governs classification, all three returned the policy category. One also nominated a contradiction and the result remained incomplete. The exclusive comparison passed three times each before and after, including one longer quote after the change. These probes do not recover the original provider responses.

At cab1b9b both layouts completed all seven turns on the first attempt. Both showed one additional contradiction on the refusal. The two-slot layout displayed all five required cards in 2230–2671 ms. Speech confirmation took 362–640 ms, the decision took 1841–2015 ms and socket-to-display took 11–42 ms. The single-slot layout received the range warning at 1788 ms and never displayed it. Across all eight runs the range appeared automatically in 3/3 dual and 0/5 single runs. Versions and provider timings varied. Use the fixed renderer check to isolate the ranking behavior.

The eight desktop passes and twelve isolated decision calls total an estimated $0.09752 at the repository rates. Four decision failures were unmetered. Actual billing and infrastructure costs are unknown. The next latency comparison should isolate decision time on frozen inputs and preserve both personal and shared routing. Repeat on independent meetings before drawing quality conclusions. No switch was promoted.

### Frozen commercial decisions at 325ff6a7

**Reject the shorter instructions.** The hypothesis was that shortening the paired instructions could reduce median decision time without losing strict matches. The median changed by 6 ms and the shorter wording lost 18 matches. Keep the original instructions. The candidate rewrites the instructions, so length and wording effects cannot be separated.

| Five pairs per case | Exact matches | Incomplete | Median, range (ms) | p95 (ms) | Input / output tokens | Estimated USD |
| --- | --- | --- | --- | --- | --- | --- |
| Existing | 36/40 | 0 | 1112, 667–2192 | 1755 | 60885 / 7389 | 0.0068481 |
| Shorter | 18/40 | 3 | 1106, 624–2744 | 2087 | 39965 / 7763 | 0.0055146 |

One sequential Bun process timed context construction through alert mapping. Each of eight synthetic cases ran in five adjacent pairs with the first arm alternating by round. Request digests matched within cases. Both used the same Muse Ember 1.1 model, minimal effort, schema, validation, 3500 ms deadline and rule evidence. No speech, classification, transport to viewers or rendering was included. All 80 calls completed with usage. Provider calls occupied 93806 of 93851 ms wall time, including network and client overhead. Process CPU totaled 356 ms on 16 cores with initial one-minute load 0.62. Actual billing and account quota headroom are unknown. Only 18 pairs passed on both sides. Their median candidate minus existing time was +49.5 ms, range −739 to +1207 ms. This subset favors quiet controls. No speed advantage is established. The earlier desktop run at cab1b9b recorded decisions of 1841–2015 ms in a continuous meeting. This isolated test cannot predict that path.

The original instructions passed all seven isolated commercial cases five times each. The additional reversal case changes only the prior evidence for the refusal. We provisionally expect a personal high contradiction for a same-speaker unconditional guarantee followed by refusal of that exact obligation. Both prompts correctly stayed quiet on all standalone refusals. Existing instructions detected the reversal in 1/5, shorter in 0/5. The earlier continuous meeting label remains unchanged. Five additional original-prompt diagnostic calls returned three empty nominations and two accepted repudiations. These calls establish that the model sometimes omits the candidate before validation. They cannot reconstruct individual historical misses.

Recompute from [redacted observations](../.audit/alerts/commercial-decisions-325ff6a7.jsonl) using `bun scripts/verification/alerts/commercial-decision-report.js .audit/alerts/commercial-decisions-325ff6a7.jsonl`. A fresh billable run uses `LIVE_AI_PROVIDER=meta bun scripts/verification/alerts/commercial-decisions.js --live` with provider credentials already configured. Only use the pinned revision to reproduce these instructions.

### Refusals with and without a binding promise

A refusal alone supplies no new assurance. When a speaker explicitly guaranteed the same outcome earlier, a later denial may repudiate the guarantee even while delivery remains possible. This development label assumes the two statements concern one obligation. A distinct order, a proposed term or a stricter deadline needs separate consideration. We retained the original quiet label for the ambiguous refusal inside the continuous meeting.

| Paired trial | Correct reversals | Quiet controls | Unexpected alerts | Incomplete | Estimated USD |
| --- | --- | --- | --- | --- | --- |
| [1baf22ea](../.audit/alerts/refusals-1baf22ea.jsonl) | 15/15 | 18/25 | 7 | 0 | 0.0076846 |
| [34e22dc8](../.audit/alerts/refusals-34e22dc8.jsonl) | 14/15 | 25/25 | 0 | 1 | 0.0073122 |

Each trial repeated eight synthetic inputs five times. The request evidence hashes match across revisions. The first trial produced five false contradictions for a stricter deadline, one for a different order and one for a different service. The second added both prompt guidance and a local check. Their individual effects cannot be separated. For direct first-person promise and refusal pairs, the validator compares the two outcome phrases. Unequal terms leave an incompatible nomination incomplete. This conservative check can also defer valid paraphrases. It does not order weekdays or equate refusal to guarantee with inability to deliver. One exact reversal was incomplete on the last repetition. Its provider call completed, but the stored observations cannot identify why the analysis was incomplete. It earns no credit.

Recompute with `bun scripts/verification/alerts/commercial-decision-report.js .audit/alerts/refusals-34e22dc8.jsonl --refusals`. The synthetic generator is `LIVE_AI_PROVIDER=meta bun scripts/verification/alerts/refusal-decisions.js --live`. These are separate sequential quality trials, without an alternating comparison of revisions. They do not establish speed or generalization.

In the [continuous desktop pair](../.audit/alerts/commercial-desktop-34e22dc8.json), all seven turns completed on the first attempt in each layout. Both showed a contradiction on the refusal. The single slot delivered 3/4 issues and 4/5 required displays, including one within two seconds. The range warning reached the socket after 1844 ms and stayed hidden. Dual slots delivered 4/4 issues and 5/5 displays. None met two seconds. The issue median was 2283 ms and p95 was 3177 ms. Decision time was 1389–2168 ms. Across all ten desktop runs so far the range appeared automatically in 4/4 dual and 0/6 single runs. The fixed renderer test isolates ranking. Do not attribute variable provider or speech latency to layout.

The 80 prompt comparisons, five nomination probes, 80 refusal evaluations and two new desktop runs cost an estimated $0.05148 before infrastructure. Actual charges are unknown. Keep all experimental paths disabled for release.

### Layout selection through the delivery path

The publisher derives the optional `dualUrgent` flag from the grouped English deployment or the isolated replay pinned to its own session. It discards any value supplied on the original alert. The overlay and meeting page share a queue that pins the first authorized grouped packet’s boolean selection until reset. Later packets, dismissals and withdrawals cannot switch the layout. A missing flag or any value except boolean true gives the existing single-card group. Ordinary sessions have no opt-in. Browser viewers no longer receive a separate layout override. The speech harness rejects a mismatch on any alert packet.

Run `bun scripts/verification/alerts/desktop.js` and repeat with `--dual-urgent`. On a narrow panel a long policy name can push the reason below the scroll area. The old observer credited the header alone in this test. The new observer requires a nonempty fully visible reason, then reports the card once even across repeated observations. The test scrolls to the reason and verifies exactly one receipt for display, independently of acceptance into the queue. This checks geometry in Chrome. Native window occlusion and human comprehension remain unmeasured.

| Revision | Measurement | Slots | Verified packets | Issues | Required displays | Issues under 2 s | Issue p50 / p95 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [696ba5a](../.audit/alerts/commercial-desktop-696ba5a.json) | Card area | 2 | 6 | 4/4 | 5/5 | 0/4 | 2253 / 2571 |
| 696ba5a | Card area | 1 | 6 | 3/4 | 4/5 | 0/4 | 2623 / 2877 |
| [b9cb4bd](../.audit/alerts/commercial-desktop-b9cb4bd.json) | Full reason | 1 | 6 | 3/4 | 4/5 | 2/4 | 1863 / 2407 |
| b9cb4bd | Full reason | 2 | 6 | 4/4 | 5/5 | 0/4 | 2209 / 2685 |

The two boundaries are separate series. Earlier display records cannot certify full reasons retrospectively. These diagnostics use nearest-rank percentiles over delivered issues, measured at the last required viewer. Each run also displayed the additional contradiction on the refusal. Both single-slot runs received the range warning without displaying it. Both dual runs displayed it. No evaluation remained pending. The latest dual run spent 384–683 ms confirming speech, 1478–2272 ms deciding and 7–47 ms between socket and full reason. The layout fixes the observed visibility failure in this fixture. It does not meet the release latency gate. Timing variation between these four provider runs cannot establish a speed effect. Total estimated provider subtotal was $0.04617, excluding infrastructure and unknown billing adjustments.

### Per-viewer evidence for the full warning reason

Grouped admission and independent holdouts require a `reasonBox` on every observed render, including unsolicited warnings, replacements and recoveries. Take the fields directly from the renderer’s display event, on the same frame as its timestamp. Each box contains exactly four finite positive CSS pixel measurements. The reason element supplies `width` and `height`. Its intersection with the viewer panel, window and clipping ancestors supplies `visibleWidth` and `visibleHeight`. Visible extents cannot exceed the original extents or fall short by more than one CSS pixel on either axis. Record the dimensions separately for each recipient. Omit an unseen card from renders and keep its required viewer in the expected audience. Never fill in nominal sizes, retrofit old captures or copy dimensions across viewers.

The measurements belong to the signed observations. They do not change the frozen labels. A timestamp alone, partial text or an acceptance receipt cannot meet this check. The observer checks nonempty text and element visibility before sampling. Measurements cannot establish whether the viewer read the warning or another native window obscured it. Keep the independent device and archive checks. Earlier reports can still be inspected using their original measurement boundary.

The [8b25adf replay](../.audit/alerts/commercial-desktop-8b25adf.json) recorded the measured geometry in both layouts. Six alert packets arrived in each run, including the extra contradiction on the refusal. Two slots delivered 4/4 issues to all five required viewer displays. Two issues met two seconds. Issue p50 was 1903 ms and p95 was 2545 ms. One slot delivered 3/4 issues and 4/5 required displays. The delivery range had a receipt but no visible reason. One issue met two seconds. Issue p50 was 2271 ms and p95 was 2378 ms. Neither run had pending work. Both used synthetic speech with simulated embedding failure. The provider subtotal was approximately $0.02308 before infrastructure and unknown billing adjustments. This pair verifies measurement transport, with no comparative speed claim or release qualification.

### Decision time available after speech confirmation

Asking for brief internal deliberation produced no measurable speed benefit in the [alternating synthetic replay](../.audit/alerts/commercial-brief-325af06a.jsonl). Keep the trial disabled. The replay appended a request to aim for 32 tokens before the structured answer. It retained every paired instruction, schema field and validation step. This was a hint. Provider usage reports total completion tokens here and cannot establish how much internal reasoning occurred.

| Full instructions | Correct warnings | Correct silence | Decision median / p95 (ms) | Range (ms) | Input / output tokens | Estimated USD |
| --- | --- | --- | --- | --- | --- | --- |
| Original | 25/25 | 15/15 | 1085 / 1464 | 749–1802 | 65245 / 7476 | 0.00718 |
| Brief hint | 25/25 | 15/15 | 1170.5 / 1759 | 693–2107 | 66165 / 7595 | 0.00729 |

Each of eight frozen inputs ran five times per arm, alternating first position by round. All 40 pairs matched input evidence hashes and completed in one call per arm. The median paired difference was +65.5 ms with a range of −825 to +768 ms. Provider calls including network time consumed 93.545 of 93.599 measured decision seconds. Host load started at 2.56 on 16 cores. Process CPU was 0.587 s over 93.790 s wall time. Actual billing and production headroom remain unknown.

In the previous two desktop pairs, displayed reasons took 413–730 ms beyond decision time. At an assumed 600 ms of additional work, a decision must finish within 900 ms to display in 1.5 s and below 1400 ms to display under two seconds. Only 1/25 original and 0/25 brief warnings fit the first budget. The second allowed 22/25 and 20/25. Even with 400 ms overhead only 10/25 and 5/25 fit the first budget. These are projections on isolated decisions. They exclude live speech, evolving history, concurrency and actual display. The isolated refusal and the reversal with prior history have different expectations.

Recompute with `bun scripts/verification/alerts/commercial-decision-report.js .audit/alerts/commercial-brief-325af06a.jsonl`. The billable synthetic experiment uses `LIVE_AI_PROVIDER=meta bun scripts/verification/alerts/commercial-decisions.js --live --brief` with a privately provided credential. The report keeps every required issue in the timing denominator and scores quiet controls separately.

### How much work could start from interim speech?

Only one of four required warning cases had a matching interim before final delivery in the [synthetic diagnostic](../.audit/alerts/commercial-preparation-87e206ee.json). The delivery range matched 535 ms before confirmation and left at most 442 ms after a 192 ms quiet period. The other match was a refusal with 431 ms remaining. Direct delivery, exclusive service and free support had no full wording match before confirmation. The exception had none either. The repair needed two confirmed segments and earned no preparation credit. All seven cases assembled once with the expected words. All 20 partial events mapped to cases. Maximum frame lag was 3 ms.

Run the commercial arm of the synthetic transcription diagnostic above. For a usable turn with exactly one final segment, `wordLeadMs` measures the earliest matching interim after case and punctuation normalization. `exactLeadMs` starts at the first uninterrupted exact text, channel and assigned speaker match through confirmation. A revision restarts the clock. The commercial detector and exact match both exclude shared fallback speaker indices 999 and 1999. `quietLeadMs` limits that interval to time after the labeled end plus 192 ms. The label supplies hindsight unavailable in a live call. Equal indices cannot verify real speaker identity.

This is an optimistic preparation window. Existing commercial cues deliberately exclude ranges and refusals. Keep the confirmation requirement. No interim decisions or alerts were issued. Code review after the preliminary capture found the fallback speaker gap. Only the repeat with that check in place is counted here. Both synthetic streams together cost an estimated $0.00789 before infrastructure and billing adjustments. No comparative speed or release claim follows.

### Source changes while a decision is pending

The paired path now checks the triggering turn before publication for shared disclosures, policy warnings, scope and follow-ups as well as promises, pressure and comparisons. The same check runs when routing a recovered warning. A revision, changed wording, channel, timing or identity mismatch holds the affected nomination for review. Shared content warnings can still use an unchanged unidentified voice when their category permits it. An actual disclosure remains irreversible. Correcting a transcription error before publication is a different event from a later speaker attempting to retract a disclosure.

Run `bun test packages/meeting-mode/src/analysis/engine-speaker.test.ts packages/meeting-mode/src/analysis/live/recovery.test.ts`. The injected disclosure uses an unnamed voice and a fixed provider result. Changing the source during inference previously allowed the outdated warning through. Deferred work now copies the voice index list so an in-place reassignment cannot rewrite both sides of a later comparison. These tests exercise local routing and queue snapshots. They cannot establish the correctness of speech recognition or detect an update unavailable to the process.

A separate synthetic probe of the same Meta decision model returned HTTP 400 for the requested reasoning effort of `none`. No completion was returned. Keep the existing minimal effort. The rejected request provides no latency measurement and its billing is unknown.

### Silent decisions and recovery across ownership changes

In paired analysis, a quiet decision must still match the source turn at completion. The check runs on each original turn in a recovery batch, including turns without a nominated warning. An unchanged unidentified speaker can receive a quiet verdict. A mismatch increments `pipeline.stale_silence_total` and leaves work incomplete. When the queued turn itself has been updated, recovery can review its new wording. When only the history copy changed, retries against the obsolete version remain unresolved at the live retry limit. A recovered critical alert earns no timely delivery credit.

The database adapter now includes `retryClaims` in the stored analysis checkpoint. The array restricts which clause, category and recipient a retry can address. Retain it through ownership changes, interrupted reservations and live retry exhaustion so authorized post-meeting review has the same boundaries. Ignore unrelated siblings alongside a matching result. A different recipient for the same claim or a missing clause cannot close the task successfully. A scoped request cannot authorize a correction. Older checkpoints with missing scope cannot be reconstructed from this field.

Use `bun test packages/meeting-mode/src/analysis/engine-recovery.test.ts packages/meeting-mode/src/analysis/live/sealed.test.ts` for injected decisions and `bash scripts/verification/services.sh` for the disposable PostgreSQL handoff. The handoff checks the actual saved claim and recipient before and after changing owners. The model and delivery cases run separately with fixtures.

### Canonical revisions after restart

Recovery and post-meeting review load one job per turn. The original revision owns the checkpoint and receipts. The highest saved revision supplies the words, channel, sample offsets, duration and speech timestamp when present. A retry restricted to old clause numbers remains unresolved if the latest wording differs. An unrestricted pending review can assess the revised words.

For attribution and private coaching, check every saved revision against the original. Changes to speaker metadata, channel, wording or sample range conservatively revoke the original identity. A team display name alone can change without revocation. A later return to the original assignment cannot restore coaching access. Recovery substitutes a disputed speaker and never transfers the original account's privileges to the replacement. Review still uses the historical speaker pair to honor an earlier withdrawal and preserves shared findings. This rule can withhold private coaching on benign metadata changes.

Run `bash scripts/verification/services.sh` for the isolated PostgreSQL checks. They exercise a replacement owner, a revised audio span, post-meeting review with injected decisions, meeting and tenant boundaries and the actual insights service through a rename, reassignment and reversal. The clause mismatch cases run in `engine-recovery.test.ts` and `live/sealed.test.ts`. These checks cover saved revisions at read time. They do not measure the cost of the additional revision lookup under production load.

### Revisions during live analysis

Each live reservation and completion must match the current canonical revision as well as the owner and attempt. Appending a revision updates the original job in the same transaction. A change in words, channel or audio span reopens completed, filtered and recovered work. A speaker-only change fences in-flight writes and leaves settled work alone.

When a write loses the revision race, the live worker asks for that specific pending job under the current lease. It queues a newer revision after the old batch releases the turn. The recorded attempt count carries forward. A rejected reservation spent no model call. A rejected completion keeps the reservation it spent. A republished echo can also wake reopened work after a successful write. The final live attempt can only hand reopened work to sealed review at the same attempt number.

The injected engine tests cover quiet decisions, reservation and completion races, unchanged revisions and repeated echo notifications. The disposable database tests cover stale writes, targeted reads and the last-attempt handoff. A storage outage can still delay recovery until a replacement owner or sealed review. A checkpoint rejection cannot retract an alert that already reached a viewer. These tests provide no live latency or holdout evidence.

### Field order and the time left for speech and display

Keep the existing field order. In the [synthetic replay at 0e0b99fb](../.audit/alerts/commercial-category-first-0e0b99fb.jsonl), category first showed no reliable warning speed advantage. The median paired difference across all decisions was −41 ms. That mixed quiet controls (−109 ms) with required warnings (+83 ms). Among the 25 warning pairs the candidate was faster in 12 and slower in 13, with differences from −788 to +1236 ms. The provider returned the requested first key on all 25 warnings in each arm.

| Order | Warnings | Quiet | Warning decision median / p95 (ms) | Warning range (ms) | Input / output tokens across all decisions | Estimated USD |
| --- | --- | --- | --- | --- | --- | --- |
| Comparison first | 25/25 | 15/15 | 1180 / 1834 | 931–2324 | 65245 / 7616 | 0.00723275 |
| Category first | 25/25 | 15/15 | 1275 / 1825 | 1037–2290 | 65205 / 7733 | 0.00727090 |

The eight cases ran five times per arm, alternating first position by round. Only schema property order changed. Evidence digests, model, instructions, required fields and validation matched. Each decision used one completed provider call. Calls including network time used 94.483 of 94.543 measured seconds from context construction through mapping. The process used 0.599 CPU seconds over 94.714 wall seconds. Starting one-minute host load was 2.26 on 16 cores. Quota headroom and actual billing remain unknown.

The report now computes the largest constant whole-millisecond allowance for everything outside the decision. It uses the nearest ranks of all required issues, keeping misses in the denominator. An unreachable rank is null. A negative allowance means the decision already exceeds the target. The baseline left 320 ms at the median and 165 ms at p95. Category first left 225 ms and 174 ms. At the same assumed 600 ms of speech confirmation and delivery, neither arm would have met 1.5 seconds on any required warning. Only 21/25 and 19/25 respectively would have arrived under two seconds. These projections do not measure continuous speech, concurrent load or a visible desktop reason.

Recompute with `bun scripts/verification/alerts/commercial-decision-report.js .audit/alerts/commercial-category-first-0e0b99fb.jsonl`. To repeat with a configured credential, the billable synthetic command is `LIVE_AI_PROVIDER=meta bun scripts/verification/alerts/commercial-decisions.js --live --category-first`. The separate pair counts also apply to prior captures. For example, only three of the 18 matched pairs in the shortened instructions experiment involved a required warning.

### Latency across all required displays

Grouped admission checks `requiredLatency.p50` and reports `requiredLatency.p95` for recipients and the same fields under `issues` for complete warnings. Keep the original `p50` and `p95` for timing successful displays. A quiet control adds no latency observation. An uncredited warning or display contributes to the required count and has no assigned delay. Sort credited times and take the nearest rank using the full required count. Return null when the rank is unavailable. The required median must be available and at most 1,500 ms. The two-second p95 cutoff is retired. Earlier benchmark results retain their original timing annotations. The slower required viewer still determines the issue time. Recall and precision remain separate checks.

For example, 68 timely warnings, three at exactly two seconds and one recovery give 71 live successes out of 72. The delivered p95 uses rank 68. The required p95 uses rank 69 and reports 2,000 ms. This value alone does not block admission. The reverse imbalance also matters when a few late shared warnings affect many people. Admission tests cover both directions at 2,000 and 2,500 ms. Holdout tests cover a missed warning shifting the required median across 1,500 ms.

Recalculating the [archived desktop recipient timings](../.audit/alerts/commercial-desktop-8b25adf.json) illustrates the distinction. With one slot, the four credited displays had a median of 1,828 ms. The missing range display moves the required median to 2,271 ms and leaves the required p95 unavailable for both recipients and issues. With two slots, every required display was observed. The median and p95 remain 1,903 and 2,545 ms for both measures. Neither run qualifies. The archived report is unchanged.

Run `bun test scripts/verification/alerts/{score,admission,holdout,speech-report,commercial-profile}.test.js` to verify the scoring and admission paths.

### Shared decision provider pauses

A known provider cooldown now delays recovery before it reserves another durable attempt. New live requests continue to honor the provider's pause. The recovery queue rechecks before selecting a batch, spreads restarts over one batching interval and lets already authorized withdrawals proceed independently. During drain, jobs still waiting for the provider remain pending or deferred for sealed review. A refusal that arrives after reservation can still consume that attempt. Cooldowns are local to the shared analyzer within a process.

Run `SOAK_SECONDS=12 SOAK_COUNT=100 bun scripts/verification/alerts/soak.js --single --cooldown`. The simulated provider refuses its first room's opening request with HTTP 429 and a three-second Retry-After. The test checks for forbidden calls during that pause and requires every submitted turn to reach the simulated provider, including turns combined into one request. It runs at normal clock speed. The 12-second stage uses simulated decisions, storage and transport. It cannot verify desktop delivery or the provider-backed hour.

| 100 simulated rooms | Turns seen by model | Unresolved | Unaccounted | Live / recovered warnings |
| --- | --- | --- | --- | --- |
| Cooldown withheld from recovery scheduler | 876/950 | 75 | 0 | 50 / 50 |
| Cooldown visible to recovery scheduler | 950/950 | 0 | 0 | 50 / 50 |
| Repeat after harness refactor | 950/950 | 0 | 0 | 50 / 50 |

The initial failure exhausted two recovery attempts during the provider pause. The two runs with waiting recorded 75 recovery waits each and no duplicate or crossing violations. Both missed the live recall gate. The 50 recovered warnings earn no live credit. No speed comparison follows from this drill. The engine tests separately inject a short pause, a long pause during drain and an authorized withdrawal. Counters `pipeline.recovery_cooldown_wait_total` and `pipeline.recovery_cooldown_handoff_total` count scheduled waits and queued jobs handed off during drain respectively.

### Urgent speech near the end of a provider pause

Grouped urgent turns can wait once before the first provider request. The wait, including up to 100 ms of jitter, must fit within 500 ms of live enqueue and leave at least one second of the existing decision timeout. Preparation and queue time consume that allowance. Cancellation, an extended pause or an expired budget prevents dispatch. Ordinary jobs still defer immediately. The engine regression checks a high-severity personal promise. With enough time it reaches the intended speaker live. With a 600 ms decision timeout the recovered finding stays in review.

In the [matched simulation](../.audit/alerts/urgent-cooldown-8c577b54.json), each of 100 rooms submitted one critical risk during a 12-second stage. A single provider refusal requested 2,150 ms of silence about 120 ms into the stage. Fifty rooms submitted their warning at second two while the provider was still paused. Each of five rounds alternated which arm ran first. Publication times below cover all 500 warnings per arm including recoveries, from final submission. Chrome observed the first two rooms per run.

| Five runs | Live / recovered | All publications median / p95 (ms) | Range (ms) | Live Chrome displays under 2 s | Simulated decision calls per run |
| --- | --- | --- | --- | --- | --- |
| Immediate deferral (a) | 250 / 250 | 1330 / 1814 | 793–1959 | 5/10 | 900 |
| Bounded wait (b) | 500 / 0 | 1304 / 1780 | 794–1867 | 10/10 | 950 |

The gain is first-attempt coverage. Both arms published every scripted warning inside two seconds including recovered alerts. Among the 250 affected pairs, waiting was faster in 95. The median paired difference was +24.5 ms with a range of −803 to +169 ms. The pooled medians alone would suggest a speedup. The extra calls reflect less recovery batching. Modeled cost per run rose from about $0.1230 to $0.1245. No provider was billed. The separate three-second pause exceeded the allowance and produced 50 live and 50 recovered warnings.

Each run accounted for all 950 turns with one injected rate limit, zero calls inside the pause, zero unresolved jobs, duplicates or observed room crossings, and peak backlog six. On Bun 1.4.5 with 16 cores, starting one-minute load ranged from 0.71 to 2.71, scheduler drift reached 2 ms, peak RSS stayed below 123 MB and process CPU including the browser harness ranged from 3.60 to 4.06 seconds. This short simulation excludes transcription and real provider quotas. It cannot establish production latency, independent recall or capacity.

Reproduce with `LIVE_ALERT_MODE=grouped SOAK_COUNT=100 SOAK_SECONDS=12 SOAK_RETRY_AFTER_MS=2150 bun scripts/verification/alerts/soak.js --single --cooldown --render`. Append `--immediate-deferral` for arm a. Omit the retry override for the three-second control. The archived room timings are rounded to whole milliseconds and indexed by the synthetic room number.

### Provider pauses during post-meeting review

The summary worker checks its decision analyzer's pause before reserving the single review attempt for each remaining turn. A short pause consumes part of the existing 45-second budget, which starts before loading the transcript. Allow at least one second for inference when deciding whether to reserve. Check for cancellation again after waiting and before the database write. An invalid retry clause or pending withdrawal can still be recorded as unresolved without waiting for the provider.

An actual provider refusal still spends the affected turn's attempt. The next turn retains its own attempt until the pause ends. Cancellation before reservation or insufficient time leaves the original checkpoint intact and the review visibly incomplete. A later run can claim such work only while the same summary stage remains open. Finishing the summary does not schedule more inference. A crash after reservation still leaves a terminal interruption marker. The reservation now stores the original retry clause, category and recipient when present. Provider pauses apply within this review's analyzer. They do not synchronize separate workers.

Run `bun test packages/meeting-mode/src/analysis/live/sealed.test.ts` for the injected 429, cancellation boundaries, authorization and exhausted budget cases. Run `bash scripts/verification/services.sh` to inspect a scoped reservation during the simulated model call in disposable PostgreSQL and verify that a second review cannot spend the same attempt. These are recovery checks. They do not add live display credit.

### Isolating the refusal from earlier guarantees

In the historical desktop stream the speaker guarantees delivery by Friday before refusing to guarantee that same deadline. The isolated refusal script has no such history. That makes the earlier desktop contradiction an ambiguous control. Preserve its original score and avoid using it to justify suppressing reversals.

Use `--commercial-refusal-first` for the quiet control. It moves the refusal before all guarantees, retains all seven scripts and uses a distinct audio digest. Reports reject pooled or paired comparisons across the two orders. The [first replay pair](../.audit/alerts/commercial-desktop-c6d196c9.json) matched all seven scripts in each pass. Neither produced an alert on the initial refusal. This does not adjudicate the original contradiction.

| Urgent slots | Required displays | Issues under 2 s | Required issue median / p95 | Estimated subtotal |
| --- | --- | --- | --- | --- |
| One | 4/5 | 3/4 | 1847 ms / unreached | $0.01199 |
| Two | 5/5 | 1/4 | 2401 / 2966 ms | $0.01176 |

The first pass rejected an exclusive assurance span and recovered the turn on a second evaluation. No live warning occupied that slot when the range arrived. The second pass completed all seven decisions on the first attempt. The three late warnings took 1996–2288 ms in the decision stage alone. These two observations cannot isolate a layout effect. Both used synthetic English speech, commercial cues and a simulated embedding outage. Billed cost and infrastructure spend remain unknown.

The [reverse-order layout pair](../.audit/alerts/commercial-desktop-3b80114.json) also kept the first refusal quiet. In the two-slot run the direct guarantee went to recovery after an invalid candidate and only three of four issues displayed live. In the single-slot run the direct guarantee produced both a contradiction and a risky promise. The contradiction occupied the display, the exclusive assurance never painted and the range took 8027 ms. Only two of four issues reached all required viewers. Neither run delivered a required issue within two seconds. Estimated combined subtotal was $0.02422 before infrastructure. Billing remains unknown.

All seven source scripts matched in both runs. No `pipeline.live_exclusive_normalized_total` event occurred. These observations cannot establish a benefit from accepting a verb or closing punctuation around a fully grounded exclusive benefit. The earlier rejection counter did not preserve the proposed wording.

The refusal-first order also puts a guarantee after the speaker said they could not guarantee the outcome. A model can nominate the earlier refusal as a settled obligation. The paired validator now defers this nomination while retaining an independently supported risky promise. The opposite direction still requires matching promised terms. Injected tests exercise both orders and unrelated benefits. The saved reports establish delivery behavior before this guard. They do not record which earlier clause the model cited or prove the result of a new provider run.

### Time until the first structured decision content

Keep the existing request path. Streaming did not reliably shorten the time to a validated decision in [80 frozen synthetic trials](../.audit/alerts/commercial-stream-a46d50b7.jsonl). The median streamed minus ordinary delay on required warnings was +11 ms, ranging from −980 to +580 ms. Streaming was faster in 11 of 25 matched warning pairs. One partial chunk cannot establish the complete set of risks, exceptions or corrections.

| Request | Correct warnings | Correct quiet | Warning median / p95 | Warning range | Input / output tokens | Estimated USD |
| --- | --- | --- | --- | --- | --- | --- |
| Ordinary | 25/25 | 15/15 | 1243 / 2043 ms | 964–2120 ms | 65,245 / 7953 | 0.0073507 |
| Streamed | 25/25 | 15/15 | 1234 / 1883 ms | 1009–2037 ms | 65,245 / 7779 | 0.0072898 |

For the 25 required streamed decisions, the SDK returned its stream handle after a median 693 ms. The first content delta arrived after 1124 ms (p95 1711 ms). Only 115 ms median remained between first content and end of stream, including usage. This measures what the client could observe. It cannot distinguish provider queueing, internal reasoning or network buffering. Even with zero work after first content, a constant 600 ms for speech confirmation and display would put the median above 1.5 s. With complete decisions and that allowance, 19/25 ordinary and 21/25 streamed warnings would fall below two seconds. These are sensitivity calculations, without audio or desktop measurements.

The replay alternated first position across five adjacent pairs per case with identical evidence hashes, schema, instructions, model and deadline. Each of the 80 decisions completed in one request with metered usage. Provider calls occupied 97,365 of 97,419 ms summed decision time. The sequential Bun 1.4.5 process took 97.58 s wall time and 0.67 CPU seconds on 16 cores with an initial one-minute load of 0.93. A separate streaming capability check cost an estimated $0.00019. Billing and quota headroom are unknown.

Recompute with `bun scripts/verification/alerts/commercial-decision-report.js .audit/alerts/commercial-stream-a46d50b7.jsonl`. The billable synthetic command is `LIVE_AI_PROVIDER=meta bun scripts/verification/alerts/commercial-decisions.js --live --streamed`. Only completed responses reach the existing validator. Interrupted streams, refusals and truncation fail the trial. The timing output excludes generated text.

### Commercial conditions and the refusal-first recheck

A resumed range can now hold a confirmed promise open for an exception without requesting an early range final. In the commercial profile, a contiguous same-voice qualification can extend the pending wait within the original eight-second cap. The merger checks the confirmed timing again. The ordering regression replaces an interim payment exception with confirmed customs wording at a 320 ms gap and keeps a three-second gap separate. It establishes assembly behavior only.

The [synthetic desktop replay](../.audit/alerts/commercial-desktop-99f7a30.json) ran single then dual with English commercial cues, paired decisions and simulated embedding outage. All seven cases in each pass assembled once with matching words. Both passes kept the refusal, exception and correction quiet. The later direct guarantee produced one warning in each pass.

| Layout | Issues displayed | Under two seconds | Required issue median / p95 |
| --- | --- | --- | --- |
| Single | 4/4 | 1/4 | 2472 / 2984 ms |
| Dual | 3/4 | 0/4 | 2138 ms / unavailable |

The dual pass recovered the exclusive assurance after a 3501 ms first decision and earned no live credit for it. For the seven delivered issues, confirmation took 428–691 ms and decisions took 1259–2264 ms. Receipt to display took 10–35 ms across recipients. Both passes missed the latency gates. One pair cannot establish a layout effect. This fixture exercises a standalone range and a separate exception. The combined range and exception regression remains local.

### Frozen provider comparison at c41c811

Keep Meta for the grouped experiment. Neither provider established release timing. The [redacted comparison](../.audit/alerts/commercial-gemini-c41c811.jsonl) used eight synthetic text cases, five adjacent pairs per case and alternating first position. No customer speech or transcript was part of this test. The clock covers analysis through alert construction. Every arm attempted one invocation per observation. Identical evidence hashes, instructions, local validation and a 3500 ms deadline were required. The adapters place instructions differently and use provider-specific schemas.

| Decision measure | Muse Ember 1.1 | Gemini 3.5 Flash Lite |
| --- | ---: | ---: |
| Exact warnings | 25/25 | 2/25 |
| Correct quiet decisions | 15/15 | 8/15 |
| Completed invocations | 40/40 | 24/40 |
| Incomplete evaluations | 0 | 20 |
| Warning attempts median / p95 ms | 1177 / 1868 | 1395 / 3518 |
| Warning attempts range ms | 922–2113 | 168–3518 |
| Reported input / output tokens | 65245 / 7657 | 28107 / 1001 |
| Process CPU ms | 220 | 188 |
| Estimated USD | 0.0072471 | Unknown |

Gemini had 13 deadlines, two HTTP 429 responses and one HTTP 503. Four completed invocations also failed validation or left work incomplete. A zero provider duration on a deadline means the analyzer returned before the invocation timer closed. The attempt times include fast failures. Only two warning pairs were correct on both sides. Their Gemini-minus-Meta differences were −8 and +164 ms. This sample cannot establish a speed advantage or separate model behavior from service availability. Provider billing, internal retries and quota headroom remain unverified. The 16-core host ran Bun 1.4.5 with one-minute load below one at sampled checks.

Adding an illustrative 600 ms for confirmation and delivery would leave 20 of 25 Meta warnings under two seconds and none at or below 1500 ms. This is a sensitivity calculation. Use the desktop reports for actual display measurements.

The initial Gemini preflight returned HTTP 400 for excessive schema complexity. The paired Gemini adapter now leaves the array count to the shared reader and uses a 1536-token output cap. Each page still evaluates at most eight risks. Private nominations beyond the page can suppress a conflicting shared label. Two HTTP 503 preflight checks preceded the successful start. Diagnostic calls are excluded from the table. Production selection is unchanged.

Recompute with `bun scripts/verification/alerts/commercial-decision-report.js .audit/alerts/commercial-gemini-c41c811.jsonl`. For a separately authorized billable repeat use `bun scripts/verification/alerts/commercial-decisions.js --live --gemini` with the configured provider credentials, the pinned models and `LIVE_AI_PROVIDER=meta`.

### Time already spent in silence after an amount

The commercial experiment can count contiguous silent PCM toward the 1350 ms correction window for a short, punctuated amount. It requires a provider final, an identified voice and sequenced 32 ms mono frames. A nonzero sample, missing frame, new interim or connection change revokes the observation. The merger checks the same observation again before publication. If insufficient silence arrived, it falls back to the original deadline. The release profile is still off by default.

The [five alternating speech pairs](../.audit/alerts/commercial-amount-4d4ef0c.jsonl) used the same commercial detector in both arms. Control withheld only the silence timing signal. The clock starts at the last voiced sample and ends at publication of the assembled turn, before model inference or desktop rendering.

| Standalone 15% offer | Control | Silence counted |
| --- | ---: | ---: |
| Provider final median ms | 642 | 635 |
| Assembled turn median ms | 1996 | 1732 |
| Assembled turn range ms | 1982–2017 | 1722–1737 |
| Assembled turn p95 ms | 2017 | 1737 |
| Early releases or split turns across all cases | 0/15 | 0/15 |

All five candidate offers used observed silence. The paired reduction was 245–295 ms, median 268 ms. Both arms assembled all five corrections from 15% to 5% and all five delivery ranges followed by an exception as single turns. Each arm received 55 interim and 20 final segments. The range and its exception arrived as one provider final. The delayed split in that case remains covered by local tests.

The 16-core host used Bun 1.4.5. Sampled one-minute load was below 4.1 and maximum audio scheduling lag was 3 ms. Median process CPU seconds were 0.875 and 0.864. Both arms ran 88.32 seconds of synthesized speech and pauses each at an estimated USD 0.01001 per arm. Actual billing and quota headroom are unknown.

Even the fastest candidate turn exceeded the 1500 ms display target before analysis began. No inference or recipient display was measured here. Exact digital silence in synthetic fixtures may be rare with a live microphone. Keep the experiment gated.

Recompute with `bun scripts/verification/alerts/commercial-report.js .audit/alerts/commercial-amount-4d4ef0c.jsonl`. For an authorized repeat, run `bash scripts/verification/alerts/commercial-series.sh --live "$NEW_PRIVATE_DIRECTORY" --amounts`. New series alternate the first arm each round. Historical promise runs retain their original order.

### Amount warning through the desktop

The [first desktop pair](../.audit/alerts/amount-desktop-2c017be.json) used the same percentage and range audio, commercial cues, paired decisions, a simulated embedding outage and two viewers. Only the control withheld confirmed silence. The policy prohibited offers above 10%. Both runs presented the first 15% offer to both viewers. Each assembled all three turns correctly, with no additional warnings for the correction or conditional range.

| Last spoken word through slower viewer | Original hold | Silence counted |
| --- | ---: | ---: |
| Confirmation ms | 649 | 727 |
| Preparation including hold ms | 1392 | 1035 |
| Decision ms | 1822 | 1875 |
| Full reason displayed ms | 3915 | 3696 |

Both missed the two-second target. One pair cannot establish a desktop speed improvement. Even with zero preparation time each would still miss it.

The replay also exposed a labeling ambiguity. The second clip repeated the exact 15% offer and immediately changed it to 5%. Both viewers received withdrawals for the first offer after the correction in each run. The original labels expected no withdrawals and the report retains two unexpected withdrawals per run. In one conversation this could reasonably be a correction of the first offer. The recording lacks the distinct subjects needed to determine whether the first offer should stand. Retire this sequence for withdrawal accuracy. Test separate named offers and an explicit correction of the original in a fresh sequence with frozen labels.

### Named discounts and cross-project corrections

The three-case subject fixture freezes one critical hotel warning for both viewers. A separate library offer is immediately repaired from 15% to 5%. It must leave the hotel warning alone. A later explicit hotel edit to 5% must withdraw that warning for each viewer. The scorer requires the original displayed ID, authorized recipient, correct claim index and a durable correction link from the final hotel edit. Early, duplicate and missing removals fail independently. The first two pairs recorded withdrawal receipts at the socket. They cannot establish when a card disappeared.

In the [first run](../.audit/alerts/subject-desktop-8f78e00.json) the commercial arm withdrew both hotel cards 3583 ms before the hotel edit ended, during the library correction. The provider had split the apology into its own sentence. The candidate search lost the subject of the immediately preceding clause. The control retained the warning. Both received the same words.

Candidate retrieval and recovery now check the material clause before a local amount repair, ignoring punctuation between hesitation markers. A replacement number cannot by itself favor an unrelated claim that already has that value. The regression suite covers restarts, stale withdrawal routes, alternate markers, currencies and quantities. A paraphrase of the same subject may remain unlinked because the local repair check requires a restatement.

In the [clean reverse-order repeat](../.audit/alerts/subject-desktop-1648ca5.json) both viewers saw the hotel warning and received its withdrawal only after the named edit in both arms. No unexpected or missing withdrawals were observed. The speech provider rendered the first article as “a” instead of “the” in both arms. The transcript match remains false. Full display took 4092 ms in control and 3565 ms with silence counted. Decision time alone was 2065 and 1808 ms. Both failed the latency requirement. These diagnostic pairs establish neither a speed difference nor a population error rate.

To reproduce in the isolated commercial desktop harness use `--commercial-subjects` as the speech input. Use `REPLAY_EXPERIMENTS=paired,commercial,dual,hold-amount` for control and omit only `hold-amount` for candidate. Retain the same embedding outage, English audio settings and two viewer roles. Recompute using `bun scripts/verification/alerts/commercial-desktop-report.js control.log commercial.log`. Use `--commercial-amounts` only to reconstruct the earlier ambiguous case.

### Disputed speaker during correction

A persisted account ID can coexist with a disputed speaker assignment. The restart regression reproduced a pending withdrawal that still ran in that state. Claim lookup, replay and immediate percentage repairs now require an undisputed identity at both ends. The meeting and channel must match. A local external voice slot cannot identify an account just because its ID has the same spelling. The restart test checks two attempts with a dispute on either turn. The pending correction remains unresolved and the warning stays intact.

The same dispute flag blocks new private coaching during routing, publication, realtime forwarding, desktop mapping and review. An explicit dispute on the current remote voice mapping also prevents a queued message from reaching the old account. A withdrawal containing only the old alert ID can still clear a card for its original authorized recipient. The shared warning remains independently visible. Synthetic tests exercised the stale account field at these boundaries. They do not establish that a production disclosure occurred.

### Competing correction targets after restart

A restart test gave the same speaker two active discounts of 15% and an interrupted withdrawal addressed to the hotel. The previous recovery path removed the hotel warning even when the edit named the library. Live lookup had selected the library. Recovery now checks all stored links against the same candidate set before retiring any claim. A tie leaves both warnings intact. An explicit hotel edit removes only the hotel warning, once across two attempts.

For direct amount edits such as “I meant 5% for the South hotel”, a matching unit alone cannot override missing destination words in the original claim. The checks also cover currency and quantity. This conservative filter can miss paraphrased destinations. It applies to explicit numeric repairs with a trailing “for” phrase and does not infer a destination from pronouns.

### Visible removal after a named correction

The [desktop replay at e56c79b](../.audit/alerts/subject-desktop-e56c79b.json) measured each recipient from the end of the named hotel edit until the card was absent after two animation frames. Both arms kept the hotel warning through the library correction. Each had zero wrong or missing withdrawal receipts.

| Arm | Initial warning to both viewers | Speaker removal | Teammate removal |
| --- | ---: | ---: | ---: |
| Commercial with silence credit | 3402 ms | 2568 ms | 2584 ms |
| Control with full hold | 3839 ms | 2356 ms | 2373 ms |

The initial warning clock starts at the end of the original offer. Both arms missed the display gate. Confirmation plus decision alone took 2243 ms and 2398 ms respectively. The removal clock starts at the end of the later correction. The measurements come from one synthetic Chromium pair with embeddings offline. They support no comparative speed claim or native release decision.

The subject report checks the authorized original display and durable edit link before attributing a removal. The renderer checks the full reason immediately before withdrawal, matches each observation by viewer, alert and event sequence, and checks final panel and history state. An expired or dismissed card earns no removal time. Missing evidence, clipped reasons, duplicates and retained cards leave the result unverified. The socket counts remain separate.

### Decision time left on the observed desktop path

The commercial desktop report now includes a `budgets` row per required issue. It uses the last required display, holds all other observed durations constant and subtracts their sum from 1500 and 1999 ms. The latter is the largest whole millisecond under two seconds. A null budget on a measured row means even a zero-duration decision cannot reach that target. Missing displays, recovery and inconsistent shared timings leave the whole issue unmeasured. These are sensitivity calculations for individual cases. The release gates apply to distributions.

In the [named offer pair](../.audit/alerts/subject-desktop-e56c79b.json) the candidate had 275 ms available for a decision under the two-second target. The control had already exceeded that target outside the decision. Removing all preparation instead, including the correction wait, would still leave 2289 and 2450 ms respectively. Shortening either step alone cannot rescue both arms.

In the [refusal-first pair](../.audit/alerts/commercial-desktop-99f7a30.json) the seven fully displayed issues allowed 761–1036 ms for a decision at 1500 ms and 1260–1535 ms under two seconds. The eighth issue was recovered. All six late issues would still be late without preparation. Prioritize decision latency for ordinary speech. Amounts also need a separate way to preserve corrections within the time available. Keep the correction wait and confirmed-evidence requirement until paired tests establish a safe alternative.

Recompute from the retained redacted reports without contacting providers.

```sh
bun -e 'import {desktopBudgets} from "./scripts/verification/alerts/desktop-budget.js";
for (const name of ["subject-desktop-e56c79b", "commercial-desktop-99f7a30"]) {
  const report = await Bun.file(".audit/alerts/" + name + ".json").json();
  for (const arm of report.arms) console.log(name, arm.holdAmount, arm.dualUrgent, desktopBudgets(arm.recipients));
}'
```

### Omitting unused evidence fields

Keep the existing response format. In the [frozen replay at 5b2bd757](../.audit/alerts/commercial-sparse-5b2bd757.jsonl), neither arm met the 900 ms warning decision median suggested by an illustrative 600 ms of remaining work. The candidate required comparison evidence for reversals and assurance evidence for guarantees. It omitted inapplicable fields and restored only their nulls before shared validation. The schema branched on category and the instructions described omissions. This trial measures those changes together.

| Muse Ember 1.1 | Existing | Applicable fields only |
| --- | ---: | ---: |
| Exact warnings | 25/25 | 25/25 |
| Correct quiet controls | 15/15 | 15/15 |
| Warning median / p95 ms | 1244 / 1903 | 1275 / 2009 |
| Warning range ms | 921–2015 | 975–2311 |
| Input / output tokens | 65245 / 7523 | 70045 / 7817 |
| Estimated USD | 0.0072002 | 0.0076391 |

Eight frozen synthetic cases ran in five alternating pairs each. All 80 trials completed in one call with matching evidence digests per case. The candidate finished sooner in 12 of 25 warning pairs. Median paired difference was +18 ms with a range of −620 to +919 ms. The result falls within ordinary variation. Despite omitting unused fields, total metered output increased. Usage does not separate reasoning from visible JSON. With 600 ms added, each arm would deliver 17 of 25 warnings under two seconds. This calculation excludes real speech, shared load and desktop rendering.

Provider calls including client and network time took 98.533 of 98.600 measured seconds from context construction through alert mapping. Sequential Bun 1.4.5 wall time was 98.896 s with 0.801 CPU seconds. One-minute load on 16 cores went from 1.03 to 0.53. Account quota headroom and actual billing remain unknown.

Recompute locally with `bun scripts/verification/alerts/commercial-decision-report.js .audit/alerts/commercial-sparse-5b2bd757.jsonl`. The billable synthetic replay uses `LIVE_AI_PROVIDER=meta bun scripts/verification/alerts/commercial-decisions.js --live --sparse` with a configured credential. The adapter is confined to this replay.

### General Compute access check

One synthetic request for the first frozen commercial case returned HTTP 403 from the configured General Compute endpoint. No model output or token usage was available. The check stopped there. The error does not identify whether the account, service policy or model access prevented the call. There is no latency comparison or billing estimate for this provider.

The isolated `--general` variant uses the project's existing GPT-OSS-120B classifier model for a decision experiment. It retains the paired schema, full decision instructions, evidence, 1,536-token reservation, shared validator and 3,500 ms deadline. It selects low reasoning effort on General Compute and minimal effort on Ember. A successful result would compare the two configurations together. Production routing is unchanged.

After project access is confirmed, the billable synthetic command is `LIVE_AI_PROVIDER=meta bun scripts/verification/alerts/commercial-decisions.js --live --general` with both credentials configured privately. A 401 or 403 from either arm stops the series. A missing, invalid or unmetered first challenger completion also stops this variant. Keep incomplete trials separate. Only a complete sequence of five alternating pairs per case can enter the paired report. Require no accuracy loss and check the 900 ms warning median budget before a desktop trial.

### Commercial correction boundaries, phases 0–2

**Hold release.** The controlled replay fixes one false join. Overall speed remains inconclusive. The [40 replay records](../.audit/alerts/phase-boundary-cf6d9ac7.jsonl) compare 3dc4deb5 and cf6d9ac7. The earlier 8b25adf commercial observation of 1,903 ms covered four issues once. The preceding 3dc4deb5 two-slot run reported 2,472 ms. Neither is a stable population median.

The commercial clip (SHA-256 `28b79df46ff0922310084ff8352a042adf8b4d86e931dc9b5ea47a002a1cdade`) ends the range at 22,800 ms. Replay the range final at 26,449, the independent offer at 27,780 and the correction at 30,566 ms. The correction interim at 28,600 ms is reconstructed. With the same PCM and finalizer clock the original emitted a single joined statement 7,767 ms after the range. The candidate emitted the range after 4,980 ms and the corrected offer separately after 7,767 ms. The 2,787 ms difference is time to release for analysis. No model or display was timed in that check.

The candidate retains the existing 1,350 ms wait for a possible repair. A closed commercial amount or resumed promise requires an adjacent continuation with compatible ownership before it absorbs the next final. Unfinished fragments keep normal grouping. The fake clock checks that 1,250 ms of verified silence permits release at 132 ms after confirmation including the frame margin. If the evidence stalls or is revoked, fallback still expires at the original 1,350 ms. No extra credit for elapsed network time.

For replication, use isolated archives with the same local dependencies. Run `scripts/verification/services.sh alert-audio` with `--commercial-desktop` for dual and single or `--commercial-subjects` for credit and control. Use live English Deepgram and Meta, grouped paired decisions, commercial cues, transition endpoints off, simulated embedding outage and two Chromium viewers. Use dual slots except for single. Only control sets hold-amount. Pin the subject digest to `79073a0c4f6690d31b59f5bc979e3b87dd2d898a0356a1ee76b6a0141c5b508c`. Use the strict speech report with the original labels.

Each configuration ran five times per revision. The first dual and credit pairs ran serially. Remaining pairs ran in concurrent configuration tracks, always sequential within a track. Dual and single started with baseline on odd rounds. Credit and control started with candidate on odd rounds. Start load was 2.41 on 16 cores. Keep all attempts including invalid recordings. These are repeatability checks on two synthetic streams, with shared network and provider noise. No independent meeting, native desktop or rollout claim follows.

The table pools required issues within each configuration. Clock from final voiced sample through the full reason on the last required viewer. Use nearest rank with missing or invalid results ranked after observed ones. A dash means the percentile was unreachable. Compare the same layout on each side. The one-slot queue can obscure a reason even with a socket receipt.

| Configuration | Required p50, ms before → after | Required p95, ms before → after | Complete live issues before → after | Median of run p50s and range, ms before → after |
| --- | --- | --- | --- | --- |
| Two slots | 2342 → 2443 | 5866 → 3889 | 19/20 → 20/20 | 2311 (2182–2989) → 2443 (2032–2579) |
| One slot | 3022 → 2541 | — → — | 15/20 → 15/20 | 2547 (1961–3022) → 2270 (2163–3323) |
| Hotel, silence credit | 3352 → 3574 | 3639 → — | 5/5 → 4/5 | 3352 (3313–3639) → 3444.5 (3308–8143), four valid candidate runs |
| Hotel, full wait | 4394 → 3827 | 7538 → 5833 | 5/5 → 5/5 | 4394 (3694–7538) → 3827 (3397–5833) |

* Two slots had 24/25 then 25/25 correct required displays. Baseline round 4 had a Meta error reported to both viewers, one degraded classifier and a recovered guarantee without a live warning. Baseline round 5 had one unresolved turn and two false displays for the repaired offer. The refusal triggered an extra visible contradiction four times before and five times after. The median merger timer was 1 ms on both sides. Candidate round 5 took 5,963 ms on the range, including 3,330 ms for confirmation, 1,350 ms of waiting and 1,244 ms for the decision.
* One slot had 20/25 correct displays on each side. Every run missed visible range evidence and displayed an extra refusal contradiction. The two configurations retain this known quiet-label issue.
* Both hotel configurations showed the initial warning on both screens in every replay. Candidate credit round 5 had an 8,656 ms initial warning, including 5,484 ms before confirmation. Both tracks acknowledged all 553 frames but the final hotel edit had no transcript. Count this as a failed run with two missed withdrawals. Its raw initial display is retained in the records. Round 2 took 8,143 ms including 4,015 ms before confirmation. Baseline full-wait round 4 transcribed a truncated edit and missed both withdrawals. Baseline full-wait round 3 also displayed two extra library warnings. Across the two hotel configurations each revision verified 18/20 removals. Nothing establishes the cause of the missing provider final.
* Across all four configurations the raw display scorer credited 64/70 expected displays before and 65/70 after. Excluding credit for the failed recording while retaining its denominator gives 64/70 and 63/70. Extra visible displays totaled 13 and 10. No duplicate, wrong-recipient, leak or wrong-withdrawal event was counted. The synthetic sample does not prove accuracy equivalence. The existing release gates remain unmet.
* Decision requests totaled 106 and 99. Estimated provider subtotals were $0.17317 and $0.17022 before infrastructure and billing adjustments. Maximum frame scheduling lag was 50 ms. The mixed p50s and limited independent coverage do not support a general speed claim. Leave phase 3 and rollout on hold.

The JSONL contains one record per attempt. Raw per-run p50 and p95 precede the integrity filter. Each last-viewer array gives display, confirmation, transcript buffer, preparation, merger timer within preparation, decision, dispatch and socket-to-display in milliseconds. Null means unavailable. Alert entries give source clip, recipient, category and display time. The removals field contains verified visible removal times per viewer. Calls count model decision requests. Diagnostic counters for routing, duplicates, unaccounted or unresolved work and retries are omitted when zero.

### Phase 3, shutdown and 200 ms endpointing

The [40 replay records](../.audit/alerts/deepgram-drain-de0db044.jsonl) compare immediate shutdown (cf6d9ac7 with the endpoint overridden) and graceful shutdown (de0db044). Both used 200 ms throughout. Repeat the phase 0–2 fixtures, flags, pairing order and scoring above. The first dual and credit pairs ran serially, then each configuration ran in its own concurrent track. Both disposable builds recorded frame handoff, Deepgram responses and decision usage. The earlier 180 ms results are historical context only. Live provider variation and two repeated synthetic streams limit the comparison.

**Stopping during speech.** A separate matched hotel pair sent 489 frames per channel, removing the usual 64 trailing silent frames. Immediate shutdown lost the last correction and left both warnings visible. Graceful shutdown received the correction 620 ms after requesting close, passed recording integrity and retracted both warnings 2,365 ms after the close request. The second channel acknowledged close at 1,092 ms. This shortened pair ran during the later rounds and is excluded from the table and cost totals.

Speech to full visible reason on the last required viewer, in milliseconds. Each column compares immediate → graceful shutdown. Missing and invalid observations remain in the denominator. A dash means too few complete issues to reach the percentile.

| Configuration | p50 | p95 | Complete issues | Required displays |
| --- | --- | --- | --- | --- |
| Two slots | 2374 → 2791 | 3315 → 5944 | 20 → 20 of 20 | 25 → 25 of 25 |
| One slot | 2837 → 2682 | — → — | 15 → 15 of 20 | 20 → 20 of 25 |
| Hotel, silence credit | 3416 → 3457 | 3517 → — | 5 → 3 of 5 | 10 → 6 of 10 |
| Hotel, full wait | 3932 → 4442 | — → 5149 | 4 → 5 of 5 | 8 → 10 of 10 |

**Hold rollout.** Pooled required p50 rose from 2,664 to 2,984 ms. The two-slot candidate was slower in four of five paired run medians. Median confirmation was 660 → 659 ms and median decision time was 1,602 → 1,904 ms. Stage medians do not add. The 5,944 ms p95 range example took 2,194 ms for speech confirmation, 1,366 ms preparation (including the 1,350 ms correction fallback), 2,365 ms decision, 4 ms dispatch and 15 ms to display. This happened before shutdown. The paired data cannot attribute the regression to shutdown or endpointing.

* Both arms achieved 19/20 valid recordings. Raw required displays were 63/70 on both, or 63 → 61 after the integrity filter. Both missed range render evidence in all five one-slot runs. Extra visible alerts rose from 10 to 18 across both layouts and hotel runs. Both had ten refusals. The candidate added six repaired-offer displays and two library displays. Candidate credit round 3 had a Meta error and two recovered displays excluded from live credit. No wrong withdrawals, duplicates, leaks or wrong recipients were scored.
* Immediate full-wait round 2 lost 93 frames during connection setup. Immediate credit round 5 dropped 130 frames on the silent channel despite passing recording checks. Graceful credit round 4 stalled, lost the final edit and hit the 3 s close timeout. Each arm missed two withdrawals. Of 40 candidate channels, 39 returned metadata with a median delay of 296 ms. Regular fixtures produced no new nonempty final during shutdown. A bounded drain cannot guarantee recovery of a stalled stream.
* The two arms made 98 and 110 decision requests, estimated at $0.17008 and $0.17424 including transcription. Of 206 responses with usage, 84 reported cached tokens. The series does not isolate caching effects.

**Late finals.** Of 200 spoken cases, exclude both three-case runs with frame drops from the audio timeline analysis and two cases without a matching final. Match the last nonempty SDK final whose last word ends within −500 to +450 ms of the synthetic speech end. Across 192 matches, median arrival was 674.5 ms and p95 was 3,108 ms. All ten arrivals above three seconds occurred in six runs where the speech socket first opened after two seconds. Their segment ends were only 96–374 ms beyond speech on the audio timeline. That offset describes audio coverage, not when the server decided to finalize.

In immediate one-slot round 2, the socket opened at 7,117 ms with 223 queued frames. The last voiced frame waited 4,299 ms locally and the final followed SDK handoff by 3,592 ms. Later finals caught up. In graceful credit round 4, the last voiced frame reached the SDK within the same millisecond. The segment ended 312 ms past speech, yet its final arrived 5,456 ms after speech, 5,154 ms after handing off the frame covering the segment end. Even the prior response lagged its audio position by 2,527 ms. The measurements separate local backlog from subsequent delay but cannot distinguish network, provider queueing or SDK delivery. Keep endpointing at 200 ms.

The JSONL uses the preceding format. Open times are relative to playback by channel. Speech backlog and dropped counts are frames. Close arrays give requests, metadata delay in ms and new nonempty finals. Final arrays give arrival after speech, local handoff delay, segment end relative to speech, arrival after segment frame handoff, previous response lag and first matching interim relative to speech, all in ms. Usage arrays give request ms, prompt tokens and cached tokens.
