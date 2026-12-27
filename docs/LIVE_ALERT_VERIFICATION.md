# Live alert verification

## Reference

The English decision path at `89452586` is preserved in the integration commit. The first diagnostic ran on `97944659` with Muse Ember 1.1, minimal decision effort and no speculative reasoning. The first ten transcripts match the earlier complex speech clips. The remaining cases include two claims in one turn, two rules of the same category, changes of speaker, benign controls and the four stateful detectors. The production path also uses low effort for parallel classification. The [case list](../scripts/verification/alerts/english.js) maps each category to its detector, audience and evidence.

Run `bun test scripts/verification/alerts` for scorer regressions and state checks. For a billable synthetic **text-only** replay, set `META_API_KEY` in the process environment and run the following from the repository root.

```sh
LIVE_AI_PROVIDER=meta bun scripts/verification/alerts/decisions.js --live
```

Optionally append case IDs such as `combined two-rules pressure`. Nonzero exit means at least one selected case failed. The [initial sample](../.audit/alerts/english-baseline.json) records category matches only. It caught missed sibling warnings, a pressure detection gap, a failed scope decision and a free-support promise routed as a shared policy warning. Do not interpret a category match as proof of correct evidence, recipient or UI display.

## Measure speech through display

Use labeled audio with claim end times on the same monotonic clock as playback. Run `observeDisplay` from [display.js](../scripts/verification/alerts/display.js) in the desktop renderer before playback. The observer records the first visible live card after a paint opportunity and skips history copies. Join alert IDs to evidence and delivery receipts. A grouped indicator alone does not prove a hidden card was displayed. Record the leading card separately from expansion delays. Check native capture and device rendering independently from browser tests.

Run `bun scripts/verification/alerts/report.js traces.jsonl` with one line per session and case. Each line includes `session`, case `id`, `endByClaim` in milliseconds, `evaluations`, `accounted`, arrays of `errors`, `charges` in USD (null for an unmetered request), `withdrawals` and `renders`. A render has the actual source session, alert ID, claim, category, rule ID when applicable, recipient, renderedMs and recovery flag. Use the synthetic roles speaker and teammate for recipients. Withdrawal entries identify alert ID and recipient. The fixture supplies ground truth. Supply independently reviewed labels for held-out recordings. Keep raw recordings and provider credentials out of git.

The scorer reports raw counts, Wilson intervals, category breakdowns, precision, recall, critical recall and nearest-rank latency percentiles. Early, recovered, duplicate and wrong-audience events do not earn a true positive. A score marked eligible applies only to the submitted cases. It cannot certify production provider capacity or real-world accuracy. Record network failures and incomplete telemetry separately. Compare repeated interleaved runs with identical audio before claiming a speedup.

## Meeting-wide revisions

Run `bun scripts/verification/alerts/revisions.js` for five accelerated one-hour histories with a correction after 1,500 seconds, 360 distinct publications and duplicate delivery attempts. The runner checks the selected subject, an ambiguous correction, an unrelated speaker, exact withdrawals, retention of a sibling promise and cleanup. Retrieval times are for index lookup in one process. The test uses simulated time and a local publisher.

Run `LIVE_AI_PROVIDER=meta bun scripts/verification/alerts/revisions.js --live` with a key for eight billable synthetic text cases. [The first sample](../.audit/alerts/revisions.json) includes all five index trials and the provider token counts. A missing or malformed decision cannot authorize a withdrawal. Failed delivery of a risky replacement preserves the prior warning. Corrections only change the current meeting. The original transcript remains evidence. The summary projects exact same-channel, same-speaker, time-aligned matches onto a separate extraction copy and supplies unmatched corrections as qualified context.

## Desktop warning groups

With Chrome installed, run `bun scripts/verification/alerts/desktop.js` or set `CHROME_BIN` to a compatible Chromium executable. The test builds an isolated page with the production React overlay, alert mapper, queue, card and styles. Its temporary browser profile and assets are removed on exit. It checks speaker and teammate views at 320 and 376 pixels wide, scope, priority, expansion, withdrawal, duplicate events, history and mute. These checks exercise a Chromium renderer. The OS capture path and native Tauri WebView require separate device measurements.

A server event marked `grouped` enables the expandable list for that meeting. The backend emits this marker in grouped mode. Personal warnings require a matching user ID and team speaker, in the same session, before entering the list or history. The renderer measures individual cards after a paint opportunity. Hidden or clipped siblings earn no display credit until they become visible.
