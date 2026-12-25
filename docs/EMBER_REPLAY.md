# Verify live Ember alerts

Set `LIVE_AI_PROVIDER=meta` and supply `META_API_KEY` to send both live decisions and parallel classification to Muse Ember 1.1. Leaving the selector unset preserves the existing provider routing. Gemini still handles embeddings and other tasks outside these two requests. Review data handling before enabling a new provider for real meetings.

With `SPECULATIVE_ENABLED=true`, the first partial starts loading session context. A punctuated partial can start one embedding per session at a time. Only an exact match with normalized final text reuses it. A revised transcript triggers fresh embedding. Only final speech can produce a warning. The decision request uses minimal reasoning, strict JSON and a 3.5 second abort deadline. A correct answer after two seconds still fails the latency objective.

## Validate speculative reasoning

With the Meta and speculation flags above, set `LIVE_SPECULATIVE_REASONING=true` to let Ember evaluate eligible punctuated partials and pending transcript turns. This sends provisional text to Meta and can incur extra charges. It is disabled by default. The trial also reserves 1.7 seconds for short monetary corrections instead of 1.35 seconds, overlapping that window with inference.

The engine allows one in-flight preview per session and channel and spaces starts by at least 2.5 seconds. It checks the session budget before starting. Only an identified speaker qualifies. Final speech still passes the normal filters, retrieval and cost gates. Reuse requires matching speech timing, channel, exact Ember request, topic and underlying evidence IDs. Changed words, new evidence, a different speaker or an invalid result force fresh evaluation. A preview cannot publish, retract or update meeting state. A stalled speech endpoint can still delay publication.

Compare the same clips with the new flag off and on. Keep endpointing, provider, reasoning effort and pacing fixed. Check `pipeline.preview_partial_started`, `pipeline.preview_pending_started`, the corresponding `_used` counters, `pipeline.preview_rejected` and `pipeline.preview_failed`. Count all attempts, including discarded requests. Separate timeouts without reported usage from known token totals. Record speech-end to WebSocket receipt, warnings before speech ends, misses and false warnings separately. Track `pipeline.live_queue_overflow_total` under load.

## Trial with pending turns and continuous speech

Set `LIVE_SPECULATIVE_REASONING=pending` to skip raw partial reasoning while retaining pending-turn inference and final validation. Keep `LIVE_AI_PROVIDER=meta` and `SPECULATIVE_ENABLED=true`. Partial embedding prefetch remains active. The previous `true` setting still enables both reasoning paths.

Separately, `STT_CLAUSE_BOUNDARIES=true` lets the STT worker emit a confirmed segment before a pause. This opt-in setting affects every session on that worker. The worker looks for sentence punctuation after at least two seconds and five words. If speech continues, it checks for a boundary after ten seconds of accumulated audio and lets an unfinished qualifier run to fourteen seconds. Checks happen on provider-final segments only. These durations are thresholds, not deadlines. Interim text alone never triggers a turn. The downstream merger can still combine adjacent turns.

Set both options for the hybrid trial. Verify `stt.clause_sentence_total` and `stt.clause_duration_total` in the STT metrics. Confirm zero starts for `pipeline.preview_partial_started` and inspect pending-turn reuse. Compare against full previews with STT clause detection off. Use both separated clips and uninterrupted audio to check for false alerts on repaired claims and missed risks in combined turns.

## Run the live check

This opt-in check makes billable calls. Use a local checkout with dependencies installed, the generated Prisma client, Docker Compose, ffmpeg and Bun. Export `DEEPGRAM_API_KEY`, `META_API_KEY` and `GEMINI_API_KEY` through your secret manager. Use the [Open Speech Repository recording](https://www.voiptroubleshooter.com/open_speech/american/OSR_us_000_0010_8k.wav). The runner verifies the file digest before streaming it.

```sh
bash scripts/verification/services.sh ember /path/to/OSR_us_000_0010_8k.wav
```

The runner creates disposable services, seeds three artificial policies and streams six English clips through the real audio WebSocket. It enables early context loading and uses Deepgram endpointing at 180 ms with no delay. Speech goes to the microphone channel. The second channel carries silence. Clips are separated by about 4.5 seconds.

Latency runs from sending the last 32 ms clip frame to receipt of the alert on the local WebSocket. The clips include a small silence margin. This excludes device capture and overlay rendering. Review the scored JSON and pipeline traces. A missing decision, wrong citation, false alarm, provider fault, failed recording check or warning at or above 2 seconds fails the run. A successful run alone cannot establish accuracy on meeting speech, multilingual conversation or overlapping speakers.
