# Conversation alert pipeline

The runtime analyzes final speech. The service defaults to `LIVE_ALERT_MODE=baseline`. The grouped candidate requires separate release approval. The [verification guide](LIVE_ALERT_VERIFICATION.md) covers English acceptance, provider limits, cost and rollback.

```mermaid
flowchart LR
  A[Final transcript] --> B[Filter noise and duplicates]
  B --> C[Retrieve meeting and organization evidence]
  C --> D[Alert decision]
  C --> E[Classification and extraction]
  D --> F[Validate each claim and recipient]
  F --> G[Deliver to authorized viewers]
  E --> H[Update topics, commitments and speaker state in order]
  H --> I[Check tone, engagement, follow-ups and agenda]
  I --> G
  F --> J[Record outcomes in grouped mode]
  G --> J
  J --> K[Recover unfinished work or show gaps in review]
```

## Delivery modes

| Mode | Behavior |
|---|---|
| `baseline` | One model risk per final. Keep the legacy per-meeting cost guard. |
| `shadow` | Exercise grouped reasoning with delivery suppressed. Production startup rejects this mode. |
| `grouped` | Validate up to eight risks per response, prioritize explicit corrections and recover deferred work. Require viewer receipts. Measure usage without a hard spending ceiling. |

The [decision analyzer](../packages/meeting-mode/src/analysis/live/live-decision.ts) evaluates raw final speech against prior statements, policies, organization facts and active commitments. It checks citations, speaker ownership, effective periods, rule identity and category thresholds. The server supplies the display text and audience. A personal warning requires a verified team member. The desktop ranks and groups only the items it is authorized to display.

The [provider adapter](../packages/meeting-mode/src/analysis/live/decision-provider.ts) owns the model calls and their response formats. With `LIVE_AI_PROVIDER=meta`, Muse Ember 1.1 makes a minimal-effort decision and a separate low-effort classification. Gemini embeddings and other meeting intelligence still require their own configuration. Without Meta, Gemini handles decisions and General Compute is the default classifier. Clef-flash labels plus Gemini extraction, and Gemini-only enrichment, remain optional.

[Detailed enrichment](../packages/meeting-mode/src/analysis/live/tier2-enrichment.ts) runs concurrently. A slow or failed classification can affect topic summaries, ownership, speaker cues or commitment details even when the model warning appears promptly. On grouped workloads the live slot becomes available after decision and delivery, before the ordered state update finishes. The baseline holds its slot through that update.

## Organization evidence

When semantic retrieval runs, a 768-dimensional embedding retrieves active
client decisions, applicable active org/client policies and client important points
in **one parameterized SQL round trip**. Each source retains its own top-two budget
and the existing similarity threshold. The in-session commitment ledger is searched
separately. Organization policies for a different client are excluded at preload
and query time.

Queries return evidence text alongside IDs and similarity, including matches
outside the bounded startup preload. Similarity selects evidence. The decision must distinguish an actual conflict from a merely related statement.

Retrieval reports `ok`, `unavailable` or `not_configured`. Missing embeddings or
failed queries must not look like a complete search with no matches. Preloaded
constraints and recent speech remain available. Older facts without authorship
cannot be assigned to a particular speaker. Anonymous clusters can link statements within a meeting. A cluster alone cannot authorize private delivery.

## Coverage and lifecycle

Each session defaults to two live evaluations. The baseline can queue 16 more. With grouped recovery configured, two pending live jobs are allowed. The scheduler prioritizes explicit corrections and time-sensitive risks. Ordinary jobs expire from the live queue at 500 ms and time-sensitive jobs at 1,000 ms. Unstarted work that loses its place is eligible for recovery. A recovered alert counts as a live miss.

The first canonical turn revision stores the analysis outcome. Speaker notices maintain their own delivery record because they can arrive after a model decision has completed. The service can retry a failed publish with the same ID. A missed personal receipt keeps the original owner's review incomplete. No unresolved private content enters a shared summary. A viewer receipt confirms desktop acceptance. The independent renderer records when the alert was painted.

Explicit corrections search the meeting claim index for relevant source statements by the same speaker. The decision must identify the claim to replace. A correction preserves unrelated claims and cannot withdraw a disclosure. A failed withdrawal retains its original route for recovery. The sealed summary worker can settle unfinished analysis in review without sending a late live warning.

Embedding readiness has a 150 ms wait budget. With enough direct evidence the grouped path can skip that wait. Ember decision requests have a 3.5 second inference deadline, and Gemini uses `GEMINI_TIER4_TIMEOUT_MS`. The release clock also includes speech finalization, queuing, retrieval and rendering at the last required viewer. The closing owner allows three seconds to drain live work before canceling remaining jobs.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `LIVE_ALERT_MODE` | `baseline` | Candidate modes are `shadow` and `grouped`. |
| `DEEPGRAM_STREAM_LANGUAGE` | `multi` | Use `en` for English acceptance runs. |
| `DEEPGRAM_CUE_ENDPOINTS` | `false` | Extra handoff endpoints only apply to grouped English. |
| `LIVE_AI_PROVIDER` | Unset | `meta` selects Ember for both live calls. Leave `LIVE_TIER2_PROVIDER` unset in this mode. The retired `MEETING_PIPELINE_MODE` has no effect. |
| `LIVE_PIPELINE_CONCURRENCY` | `2` | Overlapping evaluations per session, clamped to 1–4 |
| `GEMINI_TIER4_MODEL` | `gemini-3.5-flash-lite` | Decision model / legacy final reasoner |
| `GEMINI_TIER4_TIMEOUT_MS` | `1500` | Gemini inference deadline |
| `LIVE_TIER2_PROVIDER` | `generalcompute` | `clef` enables Clef-flash labels + Gemini extraction. `gemini` runs Gemini-only enrichment and provides a rollback independent of General Compute. |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_AUTH_TOKEN` | Unset | Required for the Clef live provider |
| `GENERALCOMPUTE_*` | Existing values | Required when General Compute handles live extraction |
| `SPECULATIVE_ENABLED` | `false` | Optional preloading only on the Ember path. No early alert decisions. |

## Historical comparison from October 2026

The earlier Mumbai probes measured three synthetic model calls in the then-deployed worker.

| Synthetic case | Compact decision | Full classification + generated alert |
|---|---:|---:|
| Revised delivery deadline | 950 ms | 2025 ms |
| Conflict with org policy | 1253 ms | 1914 ms |
| Safe scoped estimate | 1205 ms | 1545 ms |

Both variants gave the expected answers, including abstaining on the safe case. The compact decision returned 39–48 output tokens, versus 306–375 for
the combined response. These measurements exclude speech, queues, delivery and rendering.

## Verification

Use the [live alert verification guide](LIVE_ALERT_VERIFICATION.md) for current commands. Compare required viewers, owner privacy, per-category accuracy, missing and duplicate displays, p50, p95, recovery backlog and itemized cost. Trial evidence remains separate from the signed English release report.
