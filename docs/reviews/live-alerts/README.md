# Larity live alerts — architecture and release review

## Verdict

Keep the current meeting owner and improve it incrementally. Rewriting the product would discard the working evidence, receipt and recovery paths without addressing the largest delays. Keep the grouped release behind its switch. The two-second p95 cutoff is retired. The measured English speech path exceeds the separate median target. Independent audio and capacity evidence are still required for a pilot.

The review uses the integrated adaptive work at `7df4fb66` for code structure and the pinned adaptive reference at `89452586` for speech comparisons. The [verification runbook](../../LIVE_ALERT_VERIFICATION.md) gives the commands and rollout steps. Each result below has its own revision and workload. Later source changes do not inherit earlier measurements.

## Implementation checkpoint

The [reliability plan](../../LIVE_ALERT_RELIABILITY_PLAN.md) records the original proposal. Use the following checks to distinguish implemented behavior from open release work.

| Phase | What the checks establish | Remaining evidence |
| --- | --- | --- |
| 0 · Reproduction | [Recorded audit](../../LIVE_ALERT_VERIFICATION.md#reproduce-the-six-reviewed-english-recordings) separates generated issues, individual cards and complete displays. | The original temporary audio and logs are gone. Missing traces cannot be reconstructed from verdict counts. |
| 1 · Speech | [Paired audio](../../LIVE_ALERT_VERIFICATION.md#repeat-after-calendar-and-discount-validation) recorded all seven required displays across four warnings. | Zero of four paired warnings reached everyone within two seconds of the deciding phrase. [Synthetic ranges with exceptions](../../LIVE_ALERT_VERIFICATION.md#time-already-spent-in-silence-after-an-amount) passed assembly. Human audio is outstanding. |
| 2 · Decisions | [Paired comparisons](../../LIVE_ALERT_VERIFICATION.md#development-results) and grouped controls each passed 67 of 70 development trials at the second revision. | Neither passed all controls and reversals. The [provider comparison](../../LIVE_ALERT_VERIFICATION.md#frozen-provider-comparison-at-c41c811) also gives no reason to switch models. |
| 3 · Delivery | [Visible reason checks](../../LIVE_ALERT_VERIFICATION.md#per-viewer-evidence-for-the-full-warning-reason) require the full warning reason for each recipient. The release profile persists through a local restart and restore. | Native display, mixed-version rollback and failover require independent verification. |
| 4 · Latency | [Refusal-first speech](../../LIVE_ALERT_VERIFICATION.md#commercial-conditions-and-the-refusal-first-recheck) produced seven live warnings across eight opportunities and one recovery. | Only one was timely. A recovered evaluation cannot earn live credit. |
| 5 · Generalization | Admission recomputes [holdout coverage](../../LIVE_ALERT_VERIFICATION.md#check-holdout-coverage-before-inference), provider receipts and [load stages](../../LIVE_ALERT_VERIFICATION.md#provider-ramp-and-recovery-observations). | Independent human labels, a provider-backed hour and signed operational evidence remain outstanding. |

Each row has its own revision and denominator. The earlier adaptive results below provide historical comparisons. Repeated fixtures cannot be pooled into a release sample.

## Earlier adaptive measurements

| Workload | Measured result | Release interpretation |
| --- | --- | --- |
| [Public meeting](02_speech.md) | Two selected alerts, 1.576 and 1.860 s to the last viewer | The 1.718 s median misses the target. The reviewers disagreed on both interruptions. |
| [Complex English clips](02_speech.md#what-can-move-the-latency-numbers) | 20/20 expected with exact rules, 12/20 timely from clip end and 2/20 from deciding words | Ten clips repeated five times with a forced embedding outage leave ten categories unmeasured. |
| [Four hours of transport](03_operations.md#recording-pressure-and-authorization) | 100 rooms, all 11,252,600 receipts reconciled, 92.16 GB verified | Transport passed with synthetic audio and stubbed speech recognition. |
| [Healthy simulation](03_operations.md#saturation-latency-and-accounting) | 6,575/6,575 scripted risks published within two seconds | Server publication P95 was 1.464 s. Two rooms measured desktop rendering. |
| [Degraded simulation](03_operations.md#saturation-latency-and-accounting) | 6,570 live, five recovered, zero lost | Publication P95 was 2.622 s. No sustained delay increase in the last ten minutes. |

No provider-backed hour at 100 rooms was attempted. The [operations review](03_operations.md) covers costs, quotas and the remaining Linux dependency constraint. Do not use these local checks as signed production evidence.

## Findings in release order

### 1. Verify the warning each viewer actually sees

The [scorer](../../../scripts/verification/alerts/score.js) counts a shared risk as complete only after every required viewer sees the same warning. A successful send or a socket receipt alone cannot establish display. Recovered, early and missing displays must stay visible in the accounting. The stricter checks rejected a wrong-channel alert, a background result without its flag and an impossible render time. Reprocessing 16 complex-speech runs and eight meeting replays preserved the reported totals. Those recordings still have limited category coverage.

The [speech review](02_speech.md) compares the two proposed follow-ups on the public recording with two blind assessments. The reviewers disagreed on both the need to interrupt and the right time to do it. In the `16f24ac2` replay, both alert names agreed with the gallery reference. Seven other named turns included samples from the wrong person. Keep external names subject to confirmation. Do not infer a person's account or grant a private route from a name alone.

### 2. Guard correction and recovery boundaries

The [engine review](01_engine.md) follows the original and correcting claims from detection to restart. An alert can be pending while a host changes who a voice represents. A model can return a different classification on retry. A multi-recipient correction can reach only some viewers. Treat each as a separate risk to correctness. Verify both speaker assignments, retain the first audience and require every recorded withdrawal route before completing the correction.

The same check must survive an application restart and sealed review. A failed private alert cannot reappear in a shared summary. A successful sibling cannot erase evidence of failure. A valid new alert for another claim should still go through. These are higher-priority controls than reducing an already small amount of scheduler overhead.

### 3. Optimize the recognition and decision boundary

On the five repeated complex-speech runs with embeddings unavailable, 12/20 grouped risks met two seconds from clip end. Only 2/20 met it from the estimated deciding words. This distinction changes the product conclusion. Two clips had substantial following speech inside the triggering final. One needed a correction window. A [per-sample calculation](02_speech.md#what-can-move-the-latency-numbers) shows that removing all other pre-model waiting and retrieval would leave both timely counts unchanged. Keep speculative reasoning off as requested.

Measure first-byte and completion time separately on an unchanged model request. Use independent labels that identify when the deciding evidence is actually spoken. Preserve the timestamp of the earlier phrase, measure the effect of waiting for context and report false positives and withdrawals for every proposed shortcut. The earlier shortened prompt lost correct decisions. The current evidence cannot justify that trade.

### 4. Scale the measured bottleneck

The [operations review](03_operations.md) separates model load, delivery and real speech. A single busy meeting has bounded live work and a recovery path. That protects fresh speech and prevents unlimited live queue growth. Slow providers still create late and recovered findings. A simulated test with 100 rooms cannot show that the provider will accept 200 simultaneous diarized streams.

The first long transport attempt stopped at a failed membership refresh. A second attempt exposed a worker stall. Neither gets release credit. Preserve the failed measurements alongside successful runs. A current authorization may restore only the viewer that received that exact grant. A lost subscription or changed membership must stay blocked.

### 5. Limit complexity before more feature work

The production boundaries worth preserving are the owner lease, immutable turn and revision, bounded decision, per-viewer receipt and durable recovery record. Keep provider-specific parsing at the adapter boundary. Keep meeting state and publication separate. The largest avoidable complexity would come from building a second independent correction mechanism for background processing or an additional model call for every transcript fragment.

The [test structure](../../../packages/meeting-mode/src/analysis/live) changed with the implementation. A 1,265-line decision test was divided by behavior, and role, receipt, recovery and settings checks exercise their respective boundaries. The live engine remains large. The next decomposition should extract one complete responsibility with its state, such as retrieval context assembly, when that shortens the path a reviewer follows. Avoid splitting a file merely to reduce its line count.

## Before admitting a pilot

1. Secure independently labeled English recordings with permission for provider processing. Include overlap, noise, accented speech, rare categories and both policy scopes. Keep the holdout separate from tuning and freeze timestamps, audiences and expected corrections.
2. Confirm diarization, model-token and embedding allowances, including synchronized peaks and retries. Confirm the cost ledger against provider statements. Report unknown charges explicitly.
3. Run the actual speech and desktop path in 100 simultaneous meetings for an hour after ramp-up. Include early and late samples from every room and validate receipt, display, recovery and storage evidence at the same revision.
4. Require median at most 1.5 s, P95 below 2 s, critical recall at least 99%, recall at least 97%, precision at least 98%, and zero incorrect withdrawals, duplicates, leaks or silent drops. Stop on any failure. Keep admission paused through the [rollback rehearsal](../../LIVE_ALERT_VERIFICATION.md#release-and-rollback).

The available verification establishes behavior in the tested cases. It cannot certify user consent, independent labels, the deployed native renderer or provider-backed capacity. Keep the pull request in draft until the release decision is supported.
