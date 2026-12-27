# Decisions, corrections and recovery

## Keep one owner of each live room

The [meeting service](../../../packages/meeting-mode/src/service.ts) binds the recording generation, transcript and analysis store. PostgreSQL fences old owners and records the evaluation checkpoint on the turn. This gives the next owner enough information to recover unfinished analysis. A second independent owner for inference would require duplicate session ordering, membership checks and cancellation delivery. Nothing in the latency measurements supports that expense.

The earlier [engine](../../../packages/meeting-mode/src/analysis/engine.ts) spanned 1,306 lines at `7df4fb66`. At `f0228176` it has 854. [Pipeline lifecycle](../../../packages/meeting-mode/src/analysis/pipeline-runtime.ts) and [offline evaluation](../../../packages/meeting-mode/src/analysis/offline-engine.ts) now have distinct files. This split reduces the code a reviewer must follow to trace a live decision. It does not by itself reduce total system complexity. The biggest remaining maintenance risk is keeping the same evidence and audience checks in live analysis, retries and sealed review.

One useful simplification is visible in the [voice manager](../../../packages/meeting-mode/src/transcript/speakers/manager.ts). A VAD edge changes the clock estimate and the local turn history once. The manager receives the offset and owns the Redis write. Pure identity tests no longer need to replace a global Redis module. A failed write leaves the local history available. The same principle applies to model failures. A typed warning publisher in [Tier 2](../../../packages/meeting-mode/src/analysis/tiers/tier2/tier2.ts) lets fixtures capture health events without sending simulated outages to a real meeting.

## One claim can require multiple alerts

[Claim spans](../../../packages/meeting-mode/src/analysis/live/claims.ts) give the model numbered source fragments. The [batch decoder](../../../packages/meeting-mode/src/analysis/live/risk-batch.ts) accepts up to eight risks. Validation covers evidence references and claim indices. A malformed item, an overflow or a failed delivery must leave an explicit recovery obligation. The [English coverage map](../../../scripts/verification/alerts/english.js) distinguishes model decisions from topic, agenda and speaker-state detectors. All 12 types share the [category and audience contract](../../../packages/contracts/src/alerts.ts).

| Priority | Category | Eligible viewers | Primary evidence |
| ---: | --- | --- | --- |
| 1 | `policy_violation` | Team | Applicable, active rule |
| 2 | `information_risk` | Team | Sensitive disclosure |
| 3 | `self_contradiction` | Speaker | Prior statement from the same speaker |
| 4 | `team_inconsistency` | Team | Different teammate's statement |
| 5 | `client_backtrack` | Team | Earlier position of the same client speaker |
| 6 | `pressure_detected` | Team | Coercive request |
| 7 | `risky_commitment` | Speaker | Commitment without required qualification |
| 8 | `scope_creep` | Team | Change from agreed scope |
| 9 | `tone_warning` | Speaker | Deteriorating tone |
| 10 | `client_disengagement` | Team | Declining external participation |
| 11 | `missing_clarity` | Team | Unresolved follow-up or incomplete topic |
| 12 | `undiscussed_agenda` | Team | Uncovered item at close |

Team means authenticated, authorized room members. It excludes the client side of the conversation. Eligibility precedes severity and category ranking. A date contradiction and a discount rule in one turn illustrate why this matters. The speaker can see both items. Their teammate can see the discount only. Correcting the discount must leave the private date warning on the speaker's screen. An unknown speaker cannot inherit a private alert by sharing a session or voice label.

The [guardrail selector](../../../packages/meeting-mode/src/analysis/live/guardrails.ts) preserves configured ID, label, rule type, severity and client or organization scope. It ranks by relevance and retains additional pages for blocking or matched rules. Unmatched nonblocking rules beyond the page limit can be omitted. This limits model context and leaves a measurable recall risk for unseen paraphrases. An administrator can configure rules through the existing settings. The [route tests](../../../apps/control/src/features/clients/client-access.test.ts) cover organization access, creator data and the explicit disabled filter. Meeting analysis uses the meeting's context snapshot. Do not infer that toggling a rule retroactively changes an active call.

The [30-case routing matrix](../../../scripts/verification/alerts/guardrail-routing.test.js) covers both scopes, three severities and five model-assigned categories. It checks desktop visibility with a controlled model response. Production model classification accuracy is a separate question. Changes in `b7da1a05` preserve the original audience on retry and restart. A failed private delivery cannot acquire a shared route on retry or in sealed review. A valid sibling still gets an independent attempt. A failed replacement must leave the old warning active until delivery succeeds. The [delivery tests](../../../packages/meeting-mode/src/analysis/engine-delivery.test.ts) include the failed-sibling regression.

At `6085c424` the same protections apply when a new turn corrects a previous claim. A rule can occupy a different position in the next request. The [receipt check](../../../packages/meeting-mode/src/analysis/live/revisions.ts) uses the original claim, category and turn with the stable rule reference. A conflict keeps the old warning active, records `unresolved` with reason `replacement_audience` and allows independent siblings to proceed. A sibling failure on the same turn is also recorded for review. The conflict is terminal to prevent a later model omission authorizing a wider audience. This check depends on retrieving the original claim and identifying the rule.

The [review API](../../../apps/control/src/features/meetings/review/meeting-insights.service.ts) checks authorization and current speaker assignments after reading the records. A later voice assignment can revoke a private finding. It cannot grant that finding to someone else. Previously applied corrections retain their recorded owner so the assignment change cannot restore a withdrawn warning. The tests at `52d2dc38` exercise an account still on the roster after the host changes the voice assignment.

## Correct only the referenced risk

[ClaimIndex](../../../packages/meeting-mode/src/analysis/live/claim-index.ts) indexes subject terms and dimensions for the current meeting. It retrieves at most four distinct candidates for an explicit correction, keyed by speaker identity and channel. It keeps a short recent window for the model and brings in relevant earlier claims. An ambiguous reference must leave existing warnings active. Acknowledging a new estimate cannot undo an earlier disclosure.

A participant can occupy two diarization slots. If the host changes either assignment while reasoning is pending, the original match no longer proves who owns the correction. [Delivery](../../../packages/meeting-mode/src/analysis/live/delivery.ts) rechecks the current speaker and the original claim. [Live revisions](../../../packages/meeting-mode/src/analysis/live/revisions.ts) recheck the same relationship before replaying a pending withdrawal. They retain the original route set across attempts. Acknowledging one target cannot certify an unavailable sibling. Tests cover changes before selection, during inference and after recovery, plus a valid same-account, two-slot control. Legacy checkpoints lacking a complete route set have less evidence available.

At `c1b6697` five accelerated one-hour histories each processed 3,600 turns and 360 publications. The only withdrawal in every trial was `u0`, the first project. P95 index lookup at 25 minutes ranged from 0.006 to 0.038 ms locally. These times exclude model calls. The [separate eight-case text exercise](../../../.audit/alerts/revisions.json) matched the expected edits for scope, terms, amount, quantity, guarantee, ambiguity, unrelated changes and a still-risky correction. Eight clean cases cannot establish the production rate of false withdrawals.

## Keep the live queue small

[LiveEvaluationScheduler](../../../packages/meeting-mode/src/analysis/live/live-scheduler.ts) limits work per session. The production grouped path with a durable store has two pending slots. The default live concurrency is two. A correction takes priority over an urgent risk, which takes priority over ordinary speech. Ordinary pending items have a 500 ms queue deadline and identified urgent items have 1,000 ms. The pipeline releases the slot after the decision and delivery path. [Ordered commit](../../../packages/meeting-mode/src/analysis/live/commit-order.ts) preserves state order while enrichment finishes.

[Recovery](../../../packages/meeting-mode/src/analysis/live/recovery.ts) accepts at most 128 pending entries in memory and groups at most three compatible adjacent turns. Each claim must map back to its original turn. Explicit corrections stay separate. The [session](../../../packages/meeting-mode/src/analysis/live/recovery-session.ts) checks receipts and handles failures, with a retry limit and durable unresolved state. Late ordinary findings belong in authorized review. A still-active critical finding may reach a live room. Corrections that require a replacement must first confirm it reached the right audience. Closed-room review has no live publisher.

The [classifier holdout](../../../.audit/alerts/classifier-holdout.json) showed why the faster-looking adapter stayed out of the default path. Its shorter prompt lowered measured token cost by 17% but added 261 ms to the median, and both variants missed the handoff in all five repetitions. The independent decision path can continue during a classifier timeout. Retain per-stage error counters and report unknown provider charges.

## Reproduction and limits

```sh
git show 7df4fb66:packages/meeting-mode/src/analysis/engine.ts | wc -l
git show f0228176:packages/meeting-mode/src/analysis/engine.ts | wc -l
bun test packages/meeting-mode/src/analysis packages/meeting-mode/src/transcript
bun test apps/control/src/features/clients/client-access.test.ts
bun scripts/verification/alerts/revisions.js
bun scripts/verification/alerts/desktop.js
```

The last two commands use synthetic data. The desktop exercise requires a Chromium executable. Database fencing and ownership need the isolated [service checks](../../LIVE_ALERT_VERIFICATION.md#recovery-and-capacity-checks). The unit suite and accelerated histories cannot measure provider-backed accuracy during an hour of overlapping speech.
