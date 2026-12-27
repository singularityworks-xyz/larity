import {
  readReviewAnalysis,
  type SummaryScope,
  saveReviewAnalysis,
} from "@larity/db/meeting-runtime";
import { getRedisClient } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { z } from "zod";
import type { PreloadedContextPayload } from "../../constraint/types";
import { createMeetingModeLogger } from "../../logger";
import { type StoredAnalysis, storedAnalysis } from "./checkpoints";
import type { LiveAnalyzer } from "./live-analyzer";
import { LiveDecisionAnalyzer } from "./live-decision";
import { settleAnalysis } from "./sealed";

const log = createMeetingModeLogger("post-meeting-review");
const point = z.object({
  id: z.string(),
  content: z.string(),
  createdAt: z.number(),
});
const strings = z.array(z.string());
const originalContext = z.object({
  version: z.literal(1),
  loadedAt: z.number(),
  sessionId: z.string(),
  meetingId: z.string(),
  orgId: z.string(),
  clientId: z.string(),
  openDecisions: z.array(point.extend({ title: z.string(), tags: strings })),
  knownConstraints: z.array(point),
  priorCommitments: z.array(point),
  clientNameList: strings,
  calendarAgendaItems: strings,
  keywordBlocklists: strings,
  activePolicyGuardrails: z.array(
    z.object({
      id: z.string(),
      clientId: z.string().nullable(),
      description: z.string(),
      name: z.string(),
      ruleType: z.string(),
      severity: z.string(),
      keywords: strings,
      pattern: z.string().nullable(),
      isActive: z.boolean().optional(),
    })
  ),
});

async function contextForReview(
  sessionId: string
): Promise<PreloadedContextPayload | null> {
  try {
    const text = await getRedisClient()?.get(
      redisKeys.meetingContext(sessionId)
    );
    return text
      ? (originalContext.safeParse(JSON.parse(text)).data ?? null)
      : null;
  } catch {
    log.warn({ sessionId }, "Original meeting context unavailable for review");
    return null;
  }
}

export async function settleSealedMeeting(
  scope: SummaryScope,
  options: {
    analyzer?: LiveAnalyzer;
    payload?: PreloadedContextPayload | null;
  } = {}
) {
  const signal = AbortSignal.timeout(45_000);
  const rows: StoredAnalysis[] = [];
  const attempts = new Map<string, number>();
  let after: string | undefined;
  for (;;) {
    const page = await readReviewAnalysis(scope, after);
    for (const record of page) {
      const row = storedAnalysis(record, scope.sessionId);
      rows.push(row);
      if (
        row.checkpoint.state === "pending" ||
        row.checkpoint.state === "deferred"
      ) {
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
      ? await contextForReview(scope.sessionId)
      : (options.payload ?? null);
  let analyzer = options.analyzer;
  const result = await settleAnalysis({
    scope,
    rows,
    payload,
    signal,
    analyzer: {
      analyze(...args) {
        analyzer ??= new LiveDecisionAnalyzer({ grouped: true });
        return analyzer.analyze(...args);
      },
    },
    save(turn, { state, outcome, attempt, reason }) {
      const expected = attempts.get(turn.utteranceId);
      if (
        expected === undefined ||
        (state !== "recovered" && state !== "unresolved")
      ) {
        return Promise.resolve(false);
      }
      return saveReviewAnalysis(scope, turn.utteranceId, expected, {
        state,
        outcome,
        attempt,
        reason,
      });
    },
  });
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
