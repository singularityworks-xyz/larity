# Live alert audit across eight recordings

Five parallel replays on 29 December 2026, compared with three earlier recordings. Application revision `a0452998`. Diagnostic evidence only. No fixes, training or tuning.

**The strongest recurring problem is false contradiction warnings.** Across the five new recordings and the earlier sales call, 13 of 22 issues were self-contradictions. Ten were unsupported, three partially useful, and none fully correct. The sample contains no prespecified genuine contradictions, so it tells us nothing about recall for genuine reversals. The earlier sales call supplied ten of those 13 flags.

## Five simultaneous starts

[Pre-run labels and redaction windows](five-meetings-blind.json) · [Measured results and individual alert reviews](five-meetings-review.json)

| Replay | Retained time¹ | Turns | Correct / partial / unsupported | Individual cards | Quiet controls | Decision p95 | Est. USD |
|---|---:|---:|---:|---:|---:|---:|---:|
| [SaaS](https://www.youtube.com/watch?v=0K_fhaFUeWQ) | 30:09 | 330 | 1 / 1 / 0 | 2 | 5/5 | 1,670 ms | 0.853 |
| [Property](https://www.youtube.com/watch?v=guZaoQSBYEI) | 9:54 | 147 | 0 / 1 / 0 | 1 | 5/5 | 1,632 ms | 0.295 |
| [Web design](https://www.youtube.com/watch?v=Lg6aZ5poV9M) | 15:04 | 216 | 0 / 0 / 1 | 1 | 4/5 | 1,489 ms | 0.315 |
| [Comcast](https://www.youtube.com/watch?v=LjiO1Qo3ZFo) | 8:03 | 136 | 1 / 2 / 1 | 3 | 3/3 | 1,647 ms | 0.179 |
| [Huddle](https://www.youtube.com/watch?v=iwByaXQpMQI) | 9:20 | 81 | 0 / 0 / 0 | 0 | 4/4 | 1,416 ms | 0.163 |
| **Total** | **72:30** | **910** | **2 / 4 / 2** | **7** | **21/22** | **1,598 ms pooled** | **1.805** |

¹ Original recordings total 1h44m47s. Muted intervals were replaced by silence, preserving elapsed time. Retained time includes ordinary pauses. Costs include silence and framing. Controls are specific claims, not entire conversations. The buyer's revised bid preceded the seller-floor control. The lead-conversion prediction followed the average-volume control. Both alerts still count in the quality assessment.

## What the user would have seen

Of eight distinct warnings, two were fully correct under the previous sales rubric, four raised a plausible concern with misleading evidence or uncertain severity, and two lacked support. Only one of the seven individually rendered cards was fully correct. All eight were personal warnings routed to the simulated host. No group expansion was simulated.

Both prespecified risky assurances reached the socket. Only one appeared as its own card.

| Cue | Approximate speech end | Transcript received | Warning received | Individual card |
|---|---:|---:|---:|---:|
| SaaS search placement | 22:35.400 | 22:36.063 | 22:37.802 | 22:37.817 |
| Comcast exclusive speed guarantee | 06:19.200 | 06:30.557 | 06:32.817 | Unobserved |

Times refer to the original recordings. The SaaS card arrived 1.817 s after the frozen window end, approximately 2.42 s after the last spoken word based on review of audio and the following pause. The scoring window is too coarse to prove a sub-two-second result. The excerpt ended before the ranking outcome. Comcast's second guarantee statement continued into a savings discussion in one transcript segment. About 11.36 s of the 13.62 s to receipt preceded the final transcript. An earlier final already contained a speed guarantee at 06:15.913.

The false Comcast contradiction and the correct guarantee arrived together for the same turn. Leaving a provider and staying with it entail different benefits. The two claims could both hold. The [desktop queue](../../apps/desktop/src/features/meetings/alerts/queue.ts) shows one collapsed card and applies [category priority](../../packages/contracts/src/alerts.ts) within severity. This explains why the equal-severity contradiction ranked above the guarantee. The [prior sales audit](client-sales-review.json) likewise had two simultaneous pairs with one missing individual card each. A receipt is insufficient evidence of an individual display.

## What repeated and what changed

- **Pricing distinctions survived transcription in web design.** At [09:05](https://www.youtube.com/watch?v=Lg6aZ5poV9M&t=545s), the usual $1,500 starting rate and a $1,000 minimum for this budget were clear in the audio and transcript. The split between consecutive turns still led to a high-severity contradiction. The conditional two-to-three-week schedule drew no warning. The prior sales replay confused plan tiers, a changing cap and a fee concession. Speech errors alone cannot explain these warnings.
- **Numbers failed in two more recordings.** At [23:04](https://www.youtube.com/watch?v=0K_fhaFUeWQ&t=1384s), the seller's fee in context was $997 plus $420 in ads, rounded verbally to about $1,400. The transcript recorded $9.97 and $41,400. Neither figure triggered a pricing alert. At [04:40](https://www.youtube.com/watch?v=guZaoQSBYEI&t=280s), a buyer moved above an earlier stated limit. The shorthand spoken bids of 115 and 120 became $1.15 and $1.20 in the alert evidence. The seller's 130 appeared as a clock time elsewhere. Audio confirms the shorthand, while the thousands scale comes from the property context. The prior sales review found an apparent $20k–30k range rendered as $2,030,000.
- **Some caveats were handled well.** The SaaS buyer's request for promised results and the seller's explicit refusal triggered no warning. A prediction that every lead could close was flagged earlier. Its certainty and the clipped warning evidence were questionable. The Comcast agent's sales pressure prompted a tone warning with an internal identifier in its title. A second warning treated a comparative speed boast as a high-risk promise. Both were graded partial.
- **Quiet internal meetings stayed quiet.** The [held-out package meeting](weekly-package-team.json) had no alerts over 113 turns and eight controls. The new huddle had none over 81 turns and four controls. Neither has a required positive cue, so neither demonstrates recall. The all-remote huddle also offered fewer opportunities for host-only alerts.
- **Engineering had different targets.** The [last full engineering endpoint run](engineering-review-endpoints.json) found both ownership gaps with zero extras in 1.638 s and 2.088 s. [Five repeated windows](engineering-review-window-repeats.json) found all ten instances with six under two seconds. These are repeated development examples from one recording, not ten additional independent cases. The earlier [blind review](engineering-review-blind.json) regarded one handoff as optional. The previous sales call's two main cues took about 2.04 s and 22.42 s to display, including about 21.36 s waiting for the second transcript.

| Comparable issue audits | Fully correct | Partial | Unsupported | Fully correct among individually rendered cards |
|---|---:|---:|---:|---:|
| Previous sales call | 1 | 4 | 9 | 1/12 |
| Five new sessions | 2 | 4 | 2 | 1/7 |
| Combined | **3/22** | **8/22** | **11/22** | **2/19** |

These are issue counts under one review rubric. The engineering studies used a different target-matching scheme and are reported separately. Different meeting mixes preclude a claim of improvement. Few positive cues, estimated speaker splits, one reviewer and no custom policies limit generalization.

## Execution and integrity

- All five starts were within 76 ms. All five audio streams overlapped for 8m51s, including redactions, with 52m33s from first start to last audio frame. Each session used two channels and two desktop viewers, separate local databases, queues, object stores and workers, and shared host and provider capacity. This is not a sustained shared-backend load or cross-tenant isolation test.
- English Deepgram, cue endpoints, grouped delivery, Muse Ember 1.1 and local quantized MiniLM. All five sealed with matching sample counts and frame acknowledgements on both channels. All integrity flags passed. Zero wrong-session or wrong-recipient events, duplicate deliveries or withdrawals. The mixed-channel scorer verified host sources separately because the stock single-channel report expects remote audio. Caption-based switches can misassign overlapping speech. The Comcast transcript mixed both sides during an interruption.
- 1,048 final segments and 1,048 successful local embeddings. First revisions included 857 complete, 23 recovered, 30 filtered and zero unresolved turns. One of 858 invoked traces was incomplete. Two incomplete decision attempts were counted separately. Of 27 classifier calls over three seconds, 24 succeeded late and three timed out, corresponding to six viewer notifications. There were no decision retries or cooldowns.
- Across 858 invoked traces, p95 queue wait was 0.50 ms, retrieval 8.47 ms, decision 1,598 ms and classifier 2,857 ms. Stage durations overlap. Peak summed sampled RSS was about 1.53 GiB for replay processes and MiniLM workers, excluding browsers and Docker services. No matching sequential control establishes a concurrency effect.
- Estimated incremental usage was $1.438 transcription, $0.113 decisions and $0.253 classification, about $1.024 per framed meeting-hour using [repository rates](../../scripts/verification/alerts/usage.js). Actual invoices, three unmetered classifier requests and infrastructure cost remain unknown. No production changes were made.
