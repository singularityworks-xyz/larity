# Speech, identification and latency

## What a listener would have heard

The [GitLab engineering review](https://www.youtube.com/watch?v=qGFoZ8yodc4) is a diagnostic. Repeated tuning on one recording removes its value as a holdout. The initial [review rubric](../../../.audit/alerts/engineering-review-labels.json) and a [first blind assessment](../../../.audit/alerts/engineering-review-blind.json) reflect different judgments on when to ask for specificity.

| Meeting position | Judgment | Observed at `16f24ac2` |
| --- | --- | --- |
| [3:50](https://www.youtube.com/watch?v=qGFoZ8yodc4&t=230s) | The speaker defers a question about attributing contributions. Asking for an owner and a date is useful, though waiting through the rest of the exchange would give the speaker time to clarify. | Both viewers saw a medium clarity warning. The last display was 1,569 ms after the estimated cue. |
| [8:45](https://www.youtube.com/watch?v=qGFoZ8yodc4&t=525s) | A reviewer could ask for a KPI follow-up. The frozen rubric did not make that obligatory. | No warning. A broader rubric could count a miss here. |
| [20:15](https://www.youtube.com/watch?v=qGFoZ8yodc4&t=1215s) | The group discusses handing off security metrics. The later acceptance leaves responsibility and timing open. This warrants a question, with moderate confidence. | Two displays, 2,002 ms to the last viewer from the acceptance and 10,742 ms from the earlier proposal. The warning missed the strict time target. |

The [earlier measured run](../../../.audit/alerts/engineering-review-diagnostics.json) delivered both selected warnings once to each viewer, with no extras. The last warning took about 397 ms to final speech, 1,547 ms for the decision and 36 ms from socket to paint. All remaining work accounted for 22 ms. Embeddings were deliberately unavailable. Fifteen classifier requests timed out while the decision path continued. The two clues here provide little evidence about discounts, personal warnings or commitments.

The [integrated replay at `b0c11478`](../../../.audit/alerts/engineering-review-integrated.json) repeated the English, two-viewer test with the same forced embedding outage. It matched both preselected subjects. Both viewers saw the same warning once in each case. These were medium clarity prompts. The recording offered no labeled critical example.

| Clock in milliseconds | Attribution | Security reporting |
| --- | ---: | ---: |
| Estimated cue to recognition final | 452 | 602 |
| Decision | 1,058 | 1,204 |
| Remaining processing through socket receipt | 21 | 21 |
| Socket to last paint | 45 | 33 |
| Cue to last required paint | 1,576 | 1,860 |
| Earlier proposal to last required paint | — | 10,600 |

The two-cue median was 1,718 ms. Each warning beat two seconds, yet the median missed the release target. With an earlier proposal as the reference, the security warning would have been late. Two examples cannot establish tail reliability. The decision stage was faster on the second prompt than in the preceding run. The evidence does not establish a cause.

A second blind reviewer read 201 anonymous turns from the reference transcript. It would have held both alerts, describing the deferral as an acknowledged edge case and the security issue as a follow-up note. It preferred clarifying the [change in contribution accounting at 8:18](https://www.youtube.com/watch?v=qGFoZ8yodc4&t=498s) and the [distinction between a feasibility check and a historical defect report at 18:34](https://www.youtube.com/watch?v=qGFoZ8yodc4&t=1114s). Larity analyzed both exchanges and stayed quiet. The first blind reviewer would have asked about when the new metric would take effect at 8:45.

My assessment is that the explicit deferral is the stronger of the original prompts, particularly after the speaker changes the subject. The security point could be a meeting note unless a specific deliverable is expected. A changed KPI does not establish client scope creep. The discrepancy between the three assessments is a labeling question. Keep the original score and the alternatives separate until independent listeners agree on what should interrupt the call.

The trace reconciles 190 distinct turns. Of those, 181 completed, six brief acknowledgments were filtered and three recovered. At roughly 2:47 one decision reached 3,500 ms and was recovered. It produced no alert or review finding. There were 17 classifier timeouts and 34 matching viewer health events. A separate failed decision had no usage receipt. Counting all 34 events as independent failures would double the classifier count.

## A speaker number and a name need different checks

The meeting had nine visible reference speakers and ten speech clusters. In each of the last two replays a one-to-one assignment matched 794.8 of 821.2 seconds of stable, audible gallery samples (96.8%). The [reference](../../../.audit/alerts/engineering-review-gallery.json) covers the first 1,312 seconds. It excludes transitions, quiet intervals and ambiguous gallery indications. Camera focus can lag speech. This agreement score cannot estimate full-recording diarization error, overlapping speech or the number of speakers outside the sampled region.

[Eric Johnson's introduction](https://www.youtube.com/watch?v=qGFoZ8yodc4&t=2s) was the one reliable full self-introduction. The harness supplied a temporary roster and simulated host approval. On the latest run, the confirmed name appeared on 53 final turns. Stable samples showed 211.0 s correct, 15.2 s wrong across seven turns and 3.2 s missed. That is 93.28% precision and 98.51% recall for this one name, weighted by audible time. Eleven named turns had no eligible samples. Both alert windows matched (13/13 and 9/9 samples). A brief handoff near 2:48 was attributed to the wrong speaker on all eight samples in each of the last two runs. An independent scoring implementation reproduced these totals. The confirmed name matched the approved voice cluster throughout the sample, including all 15.2 seconds of that cluster attributed to another speaker by the gallery. Changing a display name alone cannot fix this error.

[Replaying stored final turns against two cached batch transcripts](../../../.audit/alerts/public-correlation.json) produced 72.27% and 73.20% name recall in a local simulation. Most lost coverage on the first version came from segments spanning multiple voices. On the integrated replay the v1 simulation lost the name for both alert windows. It also removed the mistaken name on the short handoff. These are cached batch results. A live archive write still needs independent verification. A short-turn suppression rule also removed real correct names in earlier repeats. It stays out. Before the next pilot, have two listeners label handoffs, overlap and named speaker intervals, and compare the stored archive with the live transcript.

[Speaker evidence](../../../packages/contracts/src/speakers.ts) comes from explicit introductions. Approval, role and account membership remain separate. The [identifier](../../../packages/meeting-mode/src/transcript/speakers/identifier.ts) associates remote activity with individual voice slots. The [finalizer](../../../packages/meeting-mode/src/transcript/utterances/finalizer.ts) suppresses disputed names. A question asking whether someone is the named person, a handoff and a joint introduction must not clear a dispute. The change at `4fd1ffab` passed new live and offline regressions. Re-evaluating 1,594 first-revision turns and 1,639 recognition results from eight saved meeting runs changed no introduction decisions. This is a compatibility check on previously captured text. The error at 2:48 still needs a better voice boundary.

## What can move the latency numbers

The [comparison](../../../.audit/alerts/complex-speech-outage.json) used identical synthetic clips and two Chromium viewers. The earlier adaptive path matched 18/20 on category and audience but only 5/20 with exact rule IDs. The grouped candidate at `52786790` matched 20/20, including 15 critical, and all 35 displays. Four positive examples repeated five times do not represent 20 independent positive cases. Neither the earlier build nor the candidate clears the release bar.

The [timing sensitivity report](../../../.audit/alerts/latency-bounds.json) starts with the last required viewer's first valid display. It uses two clocks, full clip end and the [estimated end of the deciding words](../../../.audit/alerts/claim-times.json). The latter is closer to a listener's experience but was estimated after reviewing the waveform. A signed test needs independent cue timestamps fixed before running.

| Calculation in milliseconds | Median | P95 | Under 2 s |
| --- | ---: | ---: | ---: |
| Observed from clip end | 1,941 | 2,505 | 12/20 |
| Estimated from deciding words | 3,801 | 4,393 | 2/20 |
| Clip end with all non-hold wait and retrieval removed | 1,925 | 2,486 | 12/20 |
| Deciding words with all non-hold wait and retrieval removed | 3,784 | 4,376 | 2/20 |
| Deciding words to final plus protected hold only | 2,240 | 2,844 | 5/20 |
| Deciding words with instant recognition after the same spoken context, hold and recorded decision | 2,989 | 3,501 | 5/20 |
| Clip end with model time reduced by 30% | 1,623 | 1,993 | 19/20 |

Rows after the first two are counterfactual arithmetic on each recorded sample. No new provider mode was tested. P95 uses nearest rank. The hypothetical 30% reduction leaves a 2,120 ms maximum. Optimizing away every millisecond after the decision would still leave the earlier phrase deadline out of reach on most examples.

The discount and publication cases have 1,450 and 2,070 ms of additional speech inside the triggering final. For the short amount, the first final arrives before the clip ends and the [endpoint policy](../../../packages/meeting-mode/src/transcript/utterances/endpoint.ts) protects a 1,350 ms correction window. Taking the whole utterance as the start of the clock makes this case look substantially faster. The [short prompt trial](../../../.audit/alerts/decision-prompt.json) saved 16 ms on positive median time and lost seven decisions. Keep the measured prompt. A decision on incomplete speech would change the evidence available to the model. Speculative reasoning and hybrid segmentation remain off.

A useful next experiment separates request-to-first-byte from response completion on identical prompts and verifies exact rule and audience matches on unseen audio. Also compare the earliest fully supported claim boundary with the recognition final. If the deciding qualification has yet to be spoken, count the earlier phrase delay and record why it happened. Do not backdate display, remove the correction window globally or drop late observations.

## Reproduce the calculation

Run from the repository root. The candidate's exact and category-only matches coincide on these 20 risks. That equality is required here because the compact file stores the category-only sample times. It does not hold on the earlier build.

```sh
python3 - <<'PY'
from pathlib import Path
import json
from math import ceil

data = Path(".audit/alerts")
load = lambda filename: json.loads((data / filename).read_text())
arm = load("complex-speech-outage.json")["candidate"]
ends = load("claim-times.json")["phraseAndClipEndMs"]
rows = arm["categoryOnlySamples"]
assert len(rows) == arm["strictRisks"]["delivered"] == arm["strictRisks"]["expected"] == 20
assert {(r["run"], r["caseId"]) for r in rows} == {(n, case) for n in range(1, 6) for case in ends}
columns = {}
def add(name, value):
    columns.setdefault(name, []).append(value)

for r in rows:
    case = r["caseId"]
    cue, end = ends[case]
    clip, model = r["displayMs"], r["decisionMs"]
    phrase = clip + end - cue
    final = r["speechToFinalMs"] + end - cue
    hold = 1350 if case == "increase" else 0
    pre = r["estimatedWaitMs"] + r["retrievalMs"] - hold
    assert pre >= 0
    assert phrase == final + hold + pre + model + r["estimatedDispatchMs"] + r["socketToDisplayMs"]
    add("clipEnd", clip)
    add("estimatedPhraseEnd", phrase)
    add("beforeDecisionExcludingHold", pre)
    add("observedDecision", model)
    add("clipWithoutOtherWaitOrRetrieval", clip - pre)
    add("phraseWithoutOtherWaitOrRetrieval", phrase - pre)
    add("phraseOnlyFinalAndHold", final + hold)
    add("phraseOnlyFinalHoldDecision", final + hold + model)
    add("phraseOnlySpokenContextHoldDecision", (0 if hold else end - cue) + hold + model)
    add("clipDecision30PercentShorter", round(clip - 0.3 * model))
    if not hold:
        add("nonAmountRemaining", clip - r["speechToFinalMs"] - model)
    add("clipNoOverheadOnNonAmount", clip if hold else r["speechToFinalMs"] + model)

def summary(values):
    a = sorted(values)
    p = lambda q: a[ceil(len(a) * q) - 1]
    return dict(n=len(a), p50=p(.50), p95=p(.95), max=max(a), under2000=sum(0 <= x < 2000 for x in a))

print(json.dumps({name: summary(v) for name, v in columns.items()}, indent=2))
PY
```

The archived raw-log cross-check used the first final for `increase` and the last for the other three cases. Ten of twenty actions already exceeded 2 s at the recognition final, fifteen after the hold. Those counts depend on the recorded boundaries. The commands below exercise the public code and require no audio or provider access.

```sh
bun test packages/contracts/src/speakers.test.ts packages/meeting-mode/src/transcript
bun test scripts/verification/alerts
```

For new live audio, [follow the private replay instructions](../../LIVE_ALERT_VERIFICATION.md#real-speech-replay). Store only aggregate evidence in Git.
