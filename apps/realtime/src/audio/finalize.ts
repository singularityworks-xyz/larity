import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { sessionManager } from "@larity/stt";
import { closingCommitments, closingRevisions } from "meeting-mode";
import { publishSessionEnd } from "../events/redis/publisher";
import { createRealtimeLogger } from "../logger";
import { getSession } from "../sessions/session";

const log = createRealtimeLogger("finalize");
export async function finalizeSession(
  sessionId: string
): Promise<{ commitments: unknown[]; revisions: unknown[] }> {
  const ts = Date.now();
  const duration = ts - (getSession(sessionId)?.startedAt ?? ts);
  await sessionManager.closeSession(sessionId);
  await publishSessionEnd({ sessionId, ts, duration });
  const local = {
    commitments: closingCommitments(sessionId),
    revisions: closingRevisions(sessionId),
  };
  try {
    await redis.srem(redisKeys.activeSessions(), sessionId);
    if (local.commitments.length || local.revisions.length) {
      return local;
    }
    const [raw, ledger] = await redis.mget(
      redisKeys.meetingCommitment(sessionId),
      redisKeys.meetingLedgerSnapshot(sessionId)
    );
    const snapshot = ledger ? JSON.parse(ledger) : undefined;
    if (snapshot?.sessionId && snapshot.sessionId !== sessionId) {
      throw new Error("Snapshot session mismatch");
    }
    const saved = snapshot?.commitments ?? JSON.parse(raw ?? "[]");
    return {
      commitments: Array.isArray(saved) ? saved : [],
      revisions: Array.isArray(snapshot?.revisions) ? snapshot.revisions : [],
    };
  } catch (err) {
    log.error({ err, sessionId }, "Cannot recover cached meeting state");
    return local;
  }
}
