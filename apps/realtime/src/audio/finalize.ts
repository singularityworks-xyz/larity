import type { Lease } from "@larity/db/meeting-runtime";
import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { getS3Config, PutObjectCommand, type S3Client } from "@larity/infra/s3";
import { sessionManager } from "@larity/stt";
import { publishSessionEnd } from "../events/redis/publisher";
import { getSession } from "../sessions/session";

export async function finalizeSession(
  sessionId: string,
  lease: Lease,
  client: S3Client
) {
  const ts = Date.now();
  const duration = ts - (getSession(sessionId)?.startedAt ?? ts);
  await sessionManager.closeSession(sessionId);
  await publishSessionEnd({ sessionId, ts, duration });
  const [raw, ledger] = await redis.mget(
    redisKeys.meetingCommitment(sessionId),
    redisKeys.meetingLedgerSnapshot(sessionId)
  );
  const commitments = raw
    ? JSON.parse(raw)
    : JSON.parse(ledger ?? "{}").commitments;
  if (Array.isArray(commitments) && commitments.length) {
    await client.send(
      new PutObjectCommand({
        Bucket: getS3Config().bucket,
        Key: `${lease.orgId}/${sessionId}/session_state.json`,
        Body: JSON.stringify({
          sessionId,
          meetingId: lease.meetingId,
          commitments,
        }),
        ContentType: "application/json",
      }),
      { abortSignal: AbortSignal.timeout(10_000) }
    );
  }
  await redis.srem(redisKeys.activeSessions(), sessionId);
}
