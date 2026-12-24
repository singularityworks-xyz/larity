# Verify live Ember alerts

Set `LIVE_AI_PROVIDER=meta` and supply `META_API_KEY` to send both live decisions and parallel classification to Muse Ember 1.1. Leaving the selector unset preserves the existing provider routing. Gemini still handles embeddings and other tasks outside these two requests. Review data handling before enabling a new provider for real meetings.

With `SPECULATIVE_ENABLED=true`, the first partial starts loading session context. A punctuated partial can start one embedding per session at a time. Only an exact match with normalized final text reuses it. A revised transcript triggers fresh embedding. Only final speech can produce a warning. Both Ember requests use `minimal` reasoning and strict JSON. The decision deadline is 3.5 seconds. `TIER2_REASONING_EFFORT` applies only to General Compute. A correct answer after two seconds still fails the latency objective.

## Run the live check

This opt-in check makes billable calls. Use a local checkout with dependencies installed, the generated Prisma client, Docker Compose, ffmpeg and Bun. Export `DEEPGRAM_API_KEY`, `META_API_KEY` and `GEMINI_API_KEY` through your secret manager. Use the [Open Speech Repository recording](https://www.voiptroubleshooter.com/open_speech/american/OSR_us_000_0010_8k.wav). The runner verifies the file digest before streaming it.

```sh
bash scripts/verification/services.sh ember /path/to/OSR_us_000_0010_8k.wav
```

The runner creates disposable services, seeds three artificial policies and streams six English clips through the real audio WebSocket. It enables early context loading and uses Deepgram endpointing at 180 ms with no delay. Speech goes to the microphone channel. The second channel carries silence. Clips are separated by about 4.5 seconds.

Latency runs from sending the last 32 ms clip frame to receipt of the alert on the local WebSocket. The clips include a small silence margin. This excludes device capture and overlay rendering. Review the scored JSON and pipeline traces. A missing decision, wrong citation, false alarm, provider fault, failed recording check or warning at or above 2 seconds fails the run. A successful run alone cannot establish accuracy on meeting speech, multilingual conversation or overlapping speakers.
