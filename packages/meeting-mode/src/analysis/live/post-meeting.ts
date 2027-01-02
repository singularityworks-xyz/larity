import {
  readReviewAnalysis,
  type SummaryScope,
  saveReviewAnalysis,
} from "@larity/db/meeting-runtime";
import { getRedisClient } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { parseMeetingContext } from "../../constraint/context";
import type { PreloadedContextPayload } from "../../constraint/types";
import { createMeetingModeLogger } from "../../logger";
import { currentMappings } from "../../transcript/speakers/mappings";
import { type StoredAnalysis, storedAnalysis } from "./checkpoints";
import type { LiveAnalyzer } from "./live-analyzer";
import { sessionAnalyzer } from "./live-decision";
import {
  needsReview,
  permitsCommitmentRecovery,
  settleAnalysis,
} from "./sealed";

const log = createMeetingModeLogger("post-meeting-review");
async function contextForReview(
  scope: SummaryScope
): Promise<PreloadedContextPayload | null> {
  const { sessionId } = scope;
  try {
    const text = await getRedisClient()?.get(
      redisKeys.meetingContext(sessionId)
    );
    return text ? parseMeetingContext(text, scope) : null;
  } catch {
    log.warn({ sessionId }, "Original meeting context unavailable for review");
    return null;
  }
}

export async function settleSealedMeeting(
  scope: SummaryScope,
  options: {
    analyzer?: LiveAnalyzer;
    commitmentUtteranceIds?: ReadonlySet<string>;
    onCommitmentSource?: (
      turn: StoredAnalysis["utterance"],
      eligible: boolean
    ) => void;
    payload?: PreloadedContextPayload | null;
  } = {}
) {
  const budgetMs = 45_000;
  const deadline = performance.now() + budgetMs;
  const signal = AbortSignal.timeout(budgetMs);
  const rows: StoredAnalysis[] = [];
  const attempts = new Map<string, number>();
  const reviewClaim = crypto.randomUUID();
  let after: string | undefined;
  let mappings: Awaited<ReturnType<typeof currentMappings>> | undefined;
  for (;;) {
    const page = await readReviewAnalysis(scope, after);
    for (const record of page) {
      mappings ??= await currentMappings(scope.sessionId);
      const row = storedAnalysis(record, scope.sessionId, mappings);
      rows.push(row);
      if (needsReview(row)) {
        attempts.set(record.turnId, row.checkpoint.attempt);
      }
    }
    after = page.at(-1)?.turnId;
    if (!after || page.length < 128) {
      break;
    }
  }
  const payload =
    options.payload === undefined && attempts.size > 0
      ? await contextForReview(scope)
      : (options.payload ?? null);
  let analyzer = options.analyzer;
  const result = await settleAnalysis({
    deadline,
    scope,
    commitmentUtteranceIds: options.commitmentUtteranceIds,
    rows,
    payload,
    signal,
    analyzer: {
      cooldownMs: (id) => analyzer?.cooldownMs?.(id) ?? 0,
      analyze(...args) {
        analyzer ??= sessionAnalyzer(true);
        return analyzer.analyze(...args);
      },
    },
    save(turn, { state, outcome, attempt, reason, retryClaims }) {
      const expected = attempts.get(turn.utteranceId);
      if (
        expected === undefined ||
        (state !== "recovered" && state !== "unresolved")
      ) {
        return Promise.resolve(false);
      }
      return saveReviewAnalysis(
        scope,
        turn.utteranceId,
        expected,
        {
          state,
          outcome,
          retryClaims,
          attempt,
          reason,
        },
        reason === "closed_withdrawal" ? undefined : reviewClaim
      );
    },
  });
  // Pass only source evidence to the authorized worker. Keep private review
  // descriptions and receipt audiences out of the summary and its logs.
  if (options.onCommitmentSource) {
    for (const row of rows) {
      options.onCommitmentSource(row.utterance, permitsCommitmentRecovery(row));
    }
  }
  const { revisions, ...counts } = result;
  const stats = {
    ...counts,
    meetingId: scope.meetingId,
    revision: scope.revision,
    edits: revisions.length,
    total: rows.length,
  };
  if (counts.pending || counts.unresolved) {
    log.warn(stats, "Meeting review has incomplete decisions");
  } else {
    log.info(stats, "Reconciled meeting review");
  }
  return result;
}
