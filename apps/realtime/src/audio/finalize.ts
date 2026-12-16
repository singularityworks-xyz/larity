import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { sessionManager } from "@larity/stt";
import { closingCommitments } from "meeting-mode";
import { publishSessionEnd } from "../events/redis/publisher";
import { createRealtimeLogger } from "../logger";
import { getSession } from "../sessions/session";

const log = createRealtimeLogger("finalize");
export async function finalizeSession(sessionId: string): Promise<unknown[]> {
  const ts = Date.now();
  const duration = ts - (getSession(sessionId)?.startedAt ?? ts);
  await sessionManager.closeSession(sessionId);
  await publishSessionEnd({ sessionId, ts, duration });
  const local = closingCommitments(sessionId);
  try {
    await redis.srem(redisKeys.activeSessions(), sessionId);
    if (local.length) {
      return local;
    }
    const [raw, ledger] = await redis.mget(
      redisKeys.meetingCommitment(sessionId),
      redisKeys.meetingLedgerSnapshot(sessionId)
    );
    const saved = ledger
      ? JSON.parse(ledger).commitments
      : JSON.parse(raw ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch (err) {
    log.error({ err, sessionId }, "Cannot recover cached meeting state");
    return local;
  }
}
