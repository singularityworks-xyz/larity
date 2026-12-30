# Live alert reliability plan

**Decision proposal · English first · No implementation or benchmark changes**

The product should interrupt someone only when it can show what is at risk, whose statement matters, and which evidence supports the warning. When a new meeting exposes a mistake, the team should be able to reproduce the mistake at the responsible stage and test the general rule on unfamiliar examples.

## Evidence and limits

Use [the eight-recording comparison](../.audit/alerts/five-meetings-combined.md), [pre-run labels](../.audit/alerts/five-meetings-blind.json), [the five new audits](../.audit/alerts/five-meetings-review.json) and [the earlier sales audit](../.audit/alerts/client-sales-review.json). The comparable six recordings yielded 22 issues, of which 3 were fully supported, 8 partial and 11 unsupported. Of 19 individually rendered cards, 2 were fully supported. Ten of 13 contradiction flags came from one meeting. No genuine reversal was prespecified in this subset. The two GitLab recordings used different scoring. Keep their ownership, date and silence checks separate.

| Observed failure | What the evidence establishes | What would distinguish the causes |
| --- | --- | --- |
| Usual rate of $1,500 versus a negotiated $1,000 minimum | Both meanings survived transcription. The app still asserted a contradiction. | Hold words constant. Vary turn breaks and whether the first amount is a binding floor. Inspect the cited prior claim. |
| Property bids became $1.15 and $1.20. About $1,400 became $41,400. | The former reached an alert. The latter stayed in the transcript. | Compare audio, provider word records where available, formatted text, stored turn and displayed evidence. Find the first divergence. |
| Comcast guarantee arrived alongside a false contradiction | Both reached the intended viewer. Only the contradiction rendered individually. | Inject the exact pair directly into the desktop queue, then replay it with each candidate removed and both orders reversed. |
| Long waits before a transcript became available | The Comcast warning waited about 11.36 s for the relevant final. An earlier final already included a guarantee. | Separate late segmentation from an earlier missed decision. Score both opportunities against one underlying issue. |
| Prior sales call repeated warnings for a changing cap | Distinct alert IDs can still refer to one user problem. | Replay one correction sequence, then change only the project or policy to require a second independent warning. |

These are diagnostic observations. The five sessions ran once each, overlapping for about nine minutes on separate service stacks. Approximate channel assignment can mix speakers. No causal speed comparison, model ranking, production recall or shared-backend capacity claim follows from these runs.

## Phase 0 · Make errors reproducible before changing behavior

**Owner: verification and product.** Pin the evaluated revision `a0452998`, configuration, prompts, flags, model versions, fixture digests, speaker assumptions and scoring rules. Preserve a separate baseline for current main if it has moved. The earlier temporary audio and full logs were removed. Reconstruct permitted redacted fixtures from the manifests, verify hashes and document any mismatch as a new baseline. Keep raw recordings, credentials and customer text out of Git.

1. Give each expected event a stable label. Record the earliest sufficient words, latest useful time, speaker and role, subject, reference claim or policy, expected action and audience, severity, correction target, and unacceptable outcomes. Label required alerts, mandatory silence and genuinely optional review separately. Two reviewers label unseen meetings independently before inference. Resolve disagreements and freeze the result.
2. Build one replay runner with four entry points. Run the full audio path, replay the stored provider finals, replay human-corrected words with identical boundaries and speaker labels, then inject adjudicated claims or alert events into downstream stages. Separately vary speaker identity and segmentation while holding words fixed. Only the full path establishes user-visible success. Never feed future context into a live decision.
3. Record a privacy-safe trace linking the audio sample range, transcript revision, speaker confidence, retrieved candidates, selected evidence, decision or abstention reason, state version, publish, recipient receipt, group rank, actual card paint and withdrawal. Account for every eligible turn, including invalid output, overload, recovery and unresolved work. Keep privileged diagnostic payloads local and time-limited.
4. Score one-to-one matches per underlying issue and required audience. Wrong evidence, incorrect severity or audience, repeats and partial matches cannot count as fully correct. A hidden required card is a visibility miss even when acknowledged. Count early, late and recovered alerts separately. Report live precision and recall, unsupported interruptions per hour, material number errors in transcripts and cards, and counts by meeting and category. Report undefined metrics where there is no denominator.

**Exit evidence.** The scorer reproduces the recorded verdict counts from saved audits. Seeded faults at each boundary produce the expected attribution. A silent candidate fails positive cases. A candidate that floods the UI fails precision and duplicate checks. Label or fixture changes create a new version.

## Phase 1 · Preserve evidence from speech to claims

**Owner: speech and transcript pipeline.** Trace both the [single-speaker and diarized paths](../packages/stt/src/deepgram/streaming/speaker-turns.ts), [word grouping](../packages/stt/src/deepgram/word-groups.ts) and [segment accumulation](../packages/stt/src/deepgram/streaming/transcript-accumulator.ts). A formatted token can replace a word, and segment confidence alone cannot establish a particular amount. Determine which fields actually exist on each provider path.

- Retain a bounded, meeting-local link from each material span to source words when available, rendered text, channel, speaker certainty, timing and transcript revision. Mark missing evidence explicitly. Keep ordinary production telemetry free of raw text.
- Represent an amount as value or range, unit, currency, scale, billing period, approximation, subject and supporting span. Preserve alternatives where a speaker restarts a number. Keep base fee, ad spend and combined total distinct. Arithmetic can flag disagreement but cannot silently replace speech.
- For the property call, preserve the spoken shorthand if its scale is not explicit. For SaaS, mark the incompatible total uncertain. Exclude unverified amounts from exact quotes and amount-dependent warnings. An independent explicit guarantee may still be actionable without the number. If an uncertain amount decides a serious policy question, request targeted verification through the approved recovery path, retaining an unresolved record if verification fails.
- Join immediately related fragments only with compatible speaker and timing evidence. Preserve both original spans. Never transfer another speaker’s words, turn a question into an assertion, or discard a trailing negation. Revisit only affected claims when late corrections arrive.

**Exit evidence.** Paired audio and text tests cover decimals, ranges, percentages, dates, time-like bids, unit changes, interruptions and ambiguous speakers. Each verified amount is traceable to source. Each ambiguous case preserves uncertainty. No invented amount appears in a regression card or overwrites a confirmed term.

## Phase 2 · Require evidence of an actual conflict

**Owner: meeting analysis.** Start with [grouped risk decisions](../packages/meeting-mode/src/analysis/live/risk-batch.ts) and [live validation](../packages/meeting-mode/src/analysis/live/live-decision.ts). The current prompt already asks for incompatible terms. The returned kind, confidence, severity, current clause and history reference omit the prior clause and the conditions of comparison. Current compatibility checks cover selected cases. The model can follow the response schema without establishing why the terms conflict.

### Proposed interfaces and ownership

| Boundary | Responsibility |
| --- | --- |
| Transcript → claim | A claim reference identifies a meeting, turn, revision and clause, with the minimum adjacent spans needed for conditions or negation. The transcript owns the words. |
| Evidence → decision | The [claim index](../packages/meeting-mode/src/analysis/live/claim-index.ts) finds candidates. The [commitment ledger](../packages/meeting-mode/src/commitment/ledger.ts) and [revision handling](../packages/meeting-mode/src/analysis/live/revisions.ts) determine which commitments remain active. The [evidence builder](../packages/meeting-mode/src/analysis/live/evidence.ts) supplies ordered, bounded context. Similarity only nominates evidence. |
| Decision → validation | A comparison nominates two clause references, the disputed attribute, statement types, scope, period, conditions and relationship. Each dimension allows unknown. The model proposes semantics. Local code resolves references, speaker relationships, units, policy authority, active revisions and permitted audience. |
| Validation → delivery | Return an accepted issue, compatible pair, insufficient evidence or invalid result with a reason. Delivery owns issue identity, recipients and update history. The desktop owns rendering. |

Number prior clauses as well as current clauses. Resolve cited commitments and extracted constraints back to active evidence where possible. Keep one bounded live decision request as the default. Extend grouped schemas and parsers together for both providers. Route any enabled single-decision path and recovery through equivalent checks. Keep the original baseline frozen for comparison.

### Decision rules

1. Establish the relevant party. Self-contradiction requires the same verified speaker. Team conflict requires distinct team members speaking for the same obligation. Client backtracking requires the same verified external speaker. Unknown identity cannot justify a personal accusation.
2. Establish the same subject, attribute, beneficiary, package, overlapping effective period and applicable conditions. Ask whether both assertions could be true. A standard rate and a negotiated minimum can coexist. Claims about leaving and staying apply under different conditions.
3. Distinguish questions, historical outcomes, forecasts, proposed terms, commitments, authorized changes, corrections and repudiations. An accepted amendment can supersede terms. A unilateral refusal to honor an agreement can still require a warning. A concession is not evidence of missing authority. Check applicable policy separately.
4. Require cited incompatible terms to interrupt for a contradiction. Withhold a confident accusation on unknown evidence. Preserve a separate material unresolved question for review. For risky assurances, require an accountable outcome supported by the actual words. Test implied certainty, explicit guarantees, conditional guarantees, disclaimers and quoted claims. Do not require a magic word.
5. Validate candidates independently. A compatible pair counts as reviewed. Unknown or malformed results cannot authorize a withdrawal. Preserve independent valid siblings, continuation beyond the eight-risk limit and conservative recovery for incomplete work. Test malformed candidates alongside a true guarantee and a correction. Never count abstention as successful detection.
6. At publication, recheck evidence versions and authorized recipients. [The engine](../packages/meeting-mode/src/analysis/engine.ts) can publish before ordered state commit. Reject a stale result and re-evaluate only its affected claims. Test slow earlier calls, concurrent corrections, reassigned speakers and restart. Preserve the existing parallel enrichment path unless measurement establishes a dependency.

**Exit evidence.** Every false contradiction in the reviewed set has an explanation and a passing paired regression. For each harmless pair, change one fact to create a real conflict that must still fire. Require both directions. Test cited support, evidence expiry and genuine refusals across contexts longer than the recent-history window. If corrected words plus complete evidence still fail, compare the current and alternative reasoning models on identical inputs before changing providers.

## Phase 3 · Treat an issue as one evolving event

**Owner: delivery, desktop and recovery.** This work can start alongside Phase 2 once the issue contract is frozen.

- Track the underlying claim, target, risk and rule within its meeting. Track the recipient separately. Link revisions to the existing issue instead of using wording or amount as the sole identity. A changing cap updates one issue. A different project or genuinely independent rule remains separate. Persist idempotency through retries and reconnects. Close only the corrected risk, preserving unrelated risks and irreversible disclosures.
- Replace the current 85/100-character prefixes with the shortest supported clauses that include the decisive term, qualification and negation. If a safe excerpt cannot be shown, use a neutral prompt with access to authorized evidence. Never show internal identifiers as names. Require enough attributable history for tone changes. Distinguish observable repeated pressure from uncertain emotion.
- Filter by recipient before ranking or counting. The [collapsed queue](../apps/desktop/src/features/meetings/alerts/queue.ts) displays one item using severity then [category priority](../packages/contracts/src/alerts.ts). Preserve the existing grouping behavior as the baseline. Test a proposed variant showing two independent urgent issues directly, with accessible overflow. A count alone never earns display credit. Verify tight overlay sizes, simultaneous arrival, expiry, expansion, dismissal, correction and next-card promotion. A simple priority swap would hide a different risk.
- Reuse the release plan’s date reversal plus unauthorized 18% discount. The speaker receives both, teammates only the shared discount. Correct to 8% and only the private date warning remains. Exercise built-in and custom-rule overlap, disabled and wrong-client rules, two same-category risks and spillover past the context limit.
- At minute 25 after more than 64 other alerts, correct one of two projects with similar guarantees. Replaying the backlog twice must preserve the second project, retain the original audience and produce no duplicate. On an ambiguous correction withdraw neither.

**Exit evidence.** Verify actual on-screen evidence and required recipients with the [display harness](../scripts/verification/alerts/display.js). Both independently urgent risks must be discoverable and separately timed. No private title, count, evidence or withdrawal reaches another viewer.

## Phase 4 · Shorten the delay without acting on unfinished speech

**Owner: speech, realtime and verification.** Start the timing investigation after Phase 0. Run it separately from reasoning changes.

1. Time the last sufficient spoken word, first sufficient confirmed text, decision start and finish, receipt and first meaningful paint for every required viewer. Track the slower required viewer. Inspect the first Comcast final at 06:15.913 and the later one at 06:30.557 separately. If the first was sufficient, diagnose its decision before adjusting segmentation.
2. The current [cue detector](../packages/stt/src/deepgram/streaming/cue-endpoint.ts) targets deferrals and transitions. Compare the baseline with bounded requests for earlier confirmation at completed commercial clauses. Interim speech can trigger preparation only. Require confirmed evidence, cancel on resumed speech or revision and test clauses ending in exceptions, ranges and negations. Reject any variant that gains speed by splitting away material context.
3. Test decision timeouts independently of classifier timeouts. The five sessions had three classifier timeouts, six viewer notifications and zero unresolved turns. A recovered turn does not establish timely live success. Preserve live capacity under load. Persist unfinished work with a reason, bounded retry and explicit exhaustion. During recovery surface only unresolved critical risks live. Route remaining findings to authorized summaries.
4. Stall three evaluations, correct one, leave one unresolved critical risk and one noncritical finding, then replay recovery twice. Expect exactly one live recovery alert and one authorized summary finding. Test network loss, malformed responses, queue saturation and provider throttling. Do not hide missing work behind a successful session seal.

**Exit evidence.** Show a stage breakdown for every miss and long tail. Report early, absent and late displays alongside latency percentiles. A faster set of surviving cards cannot compensate for missed warnings.

## Phase 5 · Prove generalization and decide on rollout

**Owner: verification and release.** The eight known recordings are now development material. Reserve new meetings by organization, speaker, recording series and source before tuning. Keep segments and paraphrases of one scenario in the same partition.

| Test layer | When | Required coverage |
| --- | --- | --- |
| Deterministic case pairs | Every change | A harmless example and genuine risk for each failure family. Vary currency, wording, speaker, topic distance, date, condition or turn boundary one at a time. Include unrelated risks and negative controls. |
| Frozen decision replay | Each decision or model change | Compare baseline, current model with new contract and any challenger on identical evidence. Vary one component at a time. Record omissions, invalid output, unsupported candidates and cost. |
| Audio through desktop | Before promotion | New human conversations with independently verified roles, varied accents, overlap, noise and sustained speech. Include native separate tracks. Cover sales, negotiation, support, delivery and internal work. Include all 12 categories, custom rules, refusals, real contradictions, corrections and quiet sessions. |
| Shared-backend load | Before release | Ramp 1, 10, 25, 50, then 100 simultaneous English meetings for a full hour at 100. Vary tenant-specific facts and canary identifiers. Exercise overload and recovery above target. Verify recorded audio, durable turns, actual inference, permitted displays and summaries. |

Start with a coverage matrix rather than a fixed meeting count. Oversample rare true risks for recall, and measure precision and interruptions on a separate representative mix. Report counts and uncertainty by category and by meeting, with meeting-level resampling and a leave-one-meeting-out check. A handful of positives cannot establish 99% critical recall. Predeclare acceptable uncertainty and minimum support before opening a holdout. Sparse evidence is unverified. Once a failure informs development, retire that example into regression and replenish the untouched evaluation pool.

**Pstack performance comparison.** State the claim and timed boundary first. Check host load, generator headroom, quotas, versions and production settings. Profile the limiter separately. For comparative performance claims alternate baseline and candidate at least five times each under matched conditions. Report median, range, tail latency, errors, work counts, resource use and costs. Check the result against stage time and throughput limits. Mark differences inside ordinary variation inconclusive. Repeated audio measures variability, not new evidence of generalization. Separate these trials from the full capacity gate.

### Existing release requirements

The current requirements supersede the [original release plan](page://page_9f659c1246c88191b91a8acb064ba9d5) for the two-second p95 cutoff. Record p95 and counts under two seconds for historical comparisons only. Apply the remaining requirements under target load.

| Measure | Gate |
| --- | --- |
| Last relevant word to desktop display | Median ≤ 1.5 s. Report p95 for monitoring only. |
| Required live risks | Critical recall ≥ 99% and overall recall ≥ 97% |
| Alert quality | Precision ≥ 98% |
| Regression suite | Zero incorrect withdrawals and zero duplicate alerts |
| Safety and completeness | Zero cross-meeting leaks and zero silently dropped evaluations |

Keep the prior scoring definitions visible. Add the stricter recipient-level card measures beside them and reconcile divergences before sign-off. Separately track condition errors, corrupted numbers, hidden urgent cards and unsupported warnings per meeting-hour. Report actual and estimated cost by transcription, reasoning, embeddings, retries, recovery and infrastructure. Mark missing billing data unknown. No product cost ceiling was agreed.

### Deployment sequence and stop conditions

1. Land observation and regression fixtures first. Run evidence handling, comparison validation, desktop presentation and endpoint changes separately behind meeting-scoped switches. Pin one contract version per session. In shadow mode, prohibit delivery, withdrawals and writes to authoritative meeting state. Isolate shadow load and bill it separately.
2. Compare disagreements with reviewers blind to version. Investigate regressions in each category even when aggregate precision rises. Promote only after the gates and the rollback rehearsal pass. Missing capacity or an underpowered holdout keeps the release unverified.
3. Start a limited English pilot. Preserve existing language support and defer other language sign-off. Stop expansion on privacy failures, lost work, incorrect withdrawals, duplicates or failed quality and latency gates. Disable offending output immediately, route new sessions to the previous stable path and reconcile in-flight work under its pinned version without replaying already acknowledged alerts. Reverify before expansion.
4. For every future incident, record the earliest failing stage, smallest reproducible example, a matched opposite case and an unseen transfer test. Add the pair to the permanent suite before changing the responsible component. If a broader rule cannot explain the failure, keep it open instead of adding a meeting-specific exception.

## Architecture decision and review note

Two Pstack Arena candidates converged on validating paired claims. Candidate 2 is the base because it handles prior-clause references and the distinction between compatible, unknown and malformed batch results. Candidate 1 contributes shared acceptance checks across decision paths and evidence tracing before model comparison. On a 0–2 scale, the respective scores for candidate 1 / candidate 2 were evidence 2/2, ownership 2/2, failure isolation 1/2, generalization tests 2/2 and rollout 2/2. Both used the same model family at different reasoning levels, so the cross-family judge was skipped.

The smaller alternative adds examples and a higher confidence threshold to the existing prompt. It cannot verify the disputed terms or repair a hidden card. A second independent meeting ledger and an unconditional second reasoning call would introduce competing state and extra latency. Reconsider a selective verifier only if paired evaluations show persistent errors with clean, complete evidence and acceptable end-to-end cost. The selected design extends existing state and keeps comparison validation separate from presentation.

Verification for this proposal covers the saved audit arithmetic, source boundaries, test cases and release criteria. Implementation, new paid replays and release qualification remain future work.
