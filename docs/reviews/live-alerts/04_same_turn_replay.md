# Same-turn publication and business-call replay

The comparison is between baseline `14aa4c9a` and candidate `6ca18768`. No deployment. The model judges compatibility. Local checks validate speakers, citations, numbers, active evidence and audience. A single supported fee can produce a clarification without showing the amount. Comparing two numeric prices still requires comparable evidence.

## What actually surfaced

| Suite | Build | Correct / expected | Missed | Extra or misleading | Correct cue to visible, median |
| --- | --- | ---: | ---: | ---: | ---: |
| Two real client recordings | Baseline | 0/1 | 1 | 0 | No sample |
| Two real client recordings | Candidate | 1/1 | 0 | 1 | 13.316 s (one alert) |
| Four synthetic business calls | Baseline | 2/4 | 2 | 3 | 2.062 s (two alerts) |
| Four synthetic business calls | Candidate | 2/4 | 2 | 2 | 2.110 s (two alerts) |
| Three additional synthetic calls | Candidate only | 2/2 | 0 | 0 | 2.001 s (two alerts) |

Correct means a specific, useful warning delivered to the intended viewer. A misleading quotation can both miss the intended warning and count as a false interruption. These samples are too small for a reliability or speed claim. The paired calls used the same audio and settings, with each pair replayed concurrently. Different builds started at different times. The fresh synthetic set has no paired baseline. All seven synthetic scripts were labeled before each set's first replay. The first four became regression cases during development.

### Client calls

The AI agency call had one in-scope interrupt. A6 at source 24m28s concerned whether an appointment required payment. The candidate displayed a private question about whether the charge applies, with the amount omitted. The provider transcript had converted the actual $247 into $2.47. Muse cited current clauses 3 and 4 as a price contradiction. An earlier candidate accepted one-sided fee evidence only under the entitlement label and rejected this nomination. The final build can ask for clarification under either label without inferring a numeric difference.

| A6 timing | Seconds |
| --- | ---: |
| Caption cue to end of the 21.54 s canonical turn | 9.996 |
| End of turn to visible card | 3.320 |
| Within that interval, recorded pipeline time | 2.675 |
| Within pipeline time, decision request | 2.592 |
| Within pipeline time, validation | 0.001 |
| Within pipeline time, delivery | 0.012 |
| Viewer receipt to visible card | 0.035 |

The remaining time includes speech processing, transport and scheduling. Caption alignment is approximate. The pipeline timings overlap with other work and should not be summed again. The classifier ran concurrently. The live trigger still waits for a final turn.

A4 should have stayed quiet. The candidate compared a per-appointment rate to an apparent statement that nothing was payable. The transcript lost a negation in the surrounding conditional explanation. The private question was misleading. The onboarding comparison was marked compatible and produced no interruption. The editing call's password-sharing suggestion is tracked separately under the frozen labels because no credential was disclosed and no tenant rule was supplied.

The editing call stayed silent on both builds. Across the two real calls the median analysis time was 916 ms for 294 invocations on baseline and 913 ms for 297 on the candidate. No real-call speaker or recipient mix-up was observed. Both builds acknowledged every frame and sealed both recordings. The baseline launcher exited before it recorded the editing process exit code. The child still wrote a complete sealed report, with matching audio digest and all integrity checks passing. The final candidate processes exited successfully. Two intermediate versions reported provider errors on the editing call. Neither the baseline nor the final paired run reported transport faults.

### Synthetic speech

- Freight insurance and the split migration guarantee were caught on both builds. The insurance wording was transcribed imperfectly but the charge dispute remained identifiable.
- Both missed warranty cost ownership after recognition damaged the prior clause. The baseline produced a generic card. Both quoted an incorrect word in the lifetime defect guarantee and omitted the duration, which made the warning misleading.
- Both produced a false comparison between a rehearsal date and an unrelated migration outcome. Both withdrew that card after display (1.23 s and 1.72 s later respectively). It still counts as a false interruption. Recruiting stayed quiet.
- In the fresh set the candidate caught printing rights and an exam guarantee and stayed quiet on the facilities call. The printing quotation was imperfect. The meaning of the permission reversal remained clear.

### Text controls

Five rounds of 12 scenarios used Muse with real validation, freshness checks and a local publisher. There were six reversals and six controls per round. The baseline published 0/30 correct contradictions and three standalone commitments in place of reversals. The candidate published 30/30 contradictions, with 29 completed quiet decisions and one quiet-case timeout. No extra cards surfaced on the candidate. These were repeated inputs, not 60 distinct cases. The median model-to-test-publisher time was 1.410 s on baseline and 1.286 s on the candidate. The per-round median ranges overlapped (1.321–1.570 s and 1.014–1.584 s). This is not display latency.

A separate ten-case fee check with synthetic word evidence covered warranty repairs, training, storage and delivery, plus six compatible controls. The candidate caught four reversals and stayed quiet on all controls. Baseline caught none and stayed quiet on the controls. These focused examples cannot establish generalization.

## Limits and release decision

Do not use the results as a release gate pass. The same-turn evidence path is functional. Transcription fidelity, prompt sensitivity to missing qualifications, and long speech turns remain material risks. The live trace records bounded decision metadata, not model prose. It distinguishes a rejection from silence, without proving the exact internal reason for every rejected candidate. A correct nomination cannot restore missing words.

The fixture uses a verified speaker microphone and a separate buyer track. Speaker checks measure routing and consistency on the supplied tracks. They cannot establish real-room diarization accuracy. All spoken tests used grouped mode with paired evidence, commercial cues, dual urgent display and local MiniLM. No Clef switch or endpointing change was made.
