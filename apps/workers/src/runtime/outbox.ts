import { prisma } from "@larity/db/client";
import { audioCleanupQueue, summaryQueue, transcribeQueue } from "@larity/jobs";
import {
  enqueueTranscriptionSummary,
  summaryJobId,
} from "@larity/jobs/meeting-handoffs";
import { rootLogger } from "../logger";

interface Dispatch {
  meetingId: string;
  orgId: string;
  revision: number;
  sessionId: string;
  stage: "CLEANUP" | "TRANSCRIBE_MIC" | "SUMMARY";
}

// Each pair of channel stages feeds one reconciliation job. Keep the outbox
// until worker completion so a Redis restart cannot lose accepted work.
async function reserve() {
  return await prisma.$queryRaw<Dispatch[]>`
 WITH due AS (
 SELECT o."meetingId", o.revision, o.stage, r."sessionId", c."orgId"
 FROM meeting_outbox o JOIN meeting_stages t USING ("meetingId",revision,stage)
 JOIN meeting_runtimes r ON r."meetingId"=o."meetingId"
 JOIN meetings m ON m.id=r."meetingId" JOIN clients c ON c.id=m."clientId"
 WHERE t."finishedAt" IS NULL AND r."sessionId" IS NOT NULL
 AND o.stage IN ('CLEANUP','TRANSCRIBE_MIC','SUMMARY')
 AND (o.stage IN ('CLEANUP','SUMMARY') OR (
   o.revision=r.revision AND r.state IN ('SEALED','PROCESSING')
   AND r."deleteBy" IS NOT NULL
   AND EXISTS (
     SELECT 1 FROM meeting_stages peer
     WHERE peer."meetingId"=o."meetingId" AND peer.revision=o.revision
       AND peer.stage='TRANSCRIBE_SYSTEM' AND peer."finishedAt" IS NULL
       AND (r."deleteBy">clock_timestamp()+interval '5 minutes' OR (
         jsonb_typeof(t.result->'utterances')='array'
         AND jsonb_typeof(peer.result->'utterances')='array'
       ))
   )
 ))
 AND o."availableAt"<=clock_timestamp()
 ORDER BY o."availableAt" LIMIT 25 FOR UPDATE OF o SKIP LOCKED
 )
 UPDATE meeting_outbox o SET "availableAt"=clock_timestamp()+interval '30 seconds'
 FROM due WHERE o."meetingId"=due."meetingId" AND o.revision=due.revision AND o.stage=due.stage
 RETURNING due.*`;
}

async function enqueue(row: Dispatch) {
  const { sessionId, meetingId, orgId, revision, stage } = row;
  if (stage === "SUMMARY") {
    const key = { meetingId, revision, stage };
    const job = await summaryQueue.getJob(
      summaryJobId({ meetingId, sessionId, orgId, revision })
    );
    if (job && (!(await job.isFailed()) || job.attemptsMade >= 9)) {
      return;
    }
    await enqueueTranscriptionSummary(summaryQueue, {
      revision,
      meetingId,
      sessionId,
      orgId,
    });
    await prisma.meetingOutbox.updateMany({
      where: key,
      data: { sentAt: new Date() },
    });
    return;
  }
  const cleanup = stage === "CLEANUP";
  const queue = cleanup ? audioCleanupQueue : transcribeQueue;
  const jobId = `${meetingId}-${revision}-${stage}`;
  const data = {
    sessionId,
    meetingId,
    orgId,
    s3Prefix: `${orgId}/${meetingId}`,
  };
  const existing = await queue.getJob(jobId);
  if (existing) {
    if (await existing.isFailed()) {
      if (!cleanup && existing.attemptsMade >= 9) {
        return;
      }
      await existing.retry();
    } else {
      return;
    }
  } else {
    await queue.add(cleanup ? "audio.cleanup" : "meeting.transcribe", data, {
      jobId,
      removeOnComplete: { age: 3600 },
    });
  }
  const where = {
    meetingId,
    revision,
    stage: {
      in: cleanup
        ? ["CLEANUP" as const]
        : ["TRANSCRIBE_MIC" as const, "TRANSCRIBE_SYSTEM" as const],
    },
  };
  await prisma.$transaction([
    prisma.meetingOutbox.updateMany({ where, data: { sentAt: new Date() } }),
    prisma.meetingStage.updateMany({
      where,
      data: { attempts: { increment: 1 } },
    }),
  ]);
}

export async function dispatchDue() {
  const rows = await reserve();
  await Promise.all(
    rows.map((row) =>
      enqueue(row).catch((err) => {
        rootLogger.error(
          { err, meetingId: row.meetingId, stage: row.stage },
          "Meeting handoff failed"
        );
      })
    )
  );
  return rows.length;
}

export function startDispatcher() {
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    running ??= dispatchDue()
      .then(() => undefined)
      .catch((err) => rootLogger.error({ err }, "Meeting outbox scan failed"))
      .finally(() => {
        running = undefined;
      });
  }, 1000);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
