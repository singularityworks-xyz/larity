import assert from "node:assert/strict";
import { prisma } from "@larity/db";
import { transcribeQueue } from "@larity/jobs";
import { fetchAndTranscribeAudio } from "../../apps/workers/src/jobs/transcribe/audio-source";
import { dispatchDue } from "../../apps/workers/src/runtime/outbox";

// Recreate a sealed job whose audio is already gone. No recording objects or
// speech credentials are needed to resume the two saved channel outputs.
export async function verifySavedTranscript({ scope: { meetingId }, id }) {
  const where = { meetingId };
  const endedAt = new Date(Date.now() - 4 * 3_600_000);
  const deleteBy = new Date(endedAt.getTime() + 3 * 3_600_000);
  await prisma.meetingRuntime.update({
    where,
    data: { state: "DRAINING", endedAt, deleteBy },
  });
  await prisma.meetingRuntime.update({
    where,
    data: {
      state: "SEALED",
      owner: null,
      leaseUntil: null,
      manifest: { version: 1, finalSamples: [0, 16_000] },
    },
  });
  await prisma.meeting.update({
    where: { id: meetingId },
    data: { status: "ENDED", endedAt },
  });
  await prisma.meetingStage.create({
    data: { meetingId, revision: 1, stage: "CLEANUP", finishedAt: new Date() },
  });
  const mic = { utterances: [] };
  const system = {
    utterances: [
      { start: 0, end: 1, text: "Reviewed.", speaker: 0, confidence: 0.95 },
    ],
  };
  const queueId = (revision) => `${meetingId}-${revision}-TRANSCRIBE_MIC`;
  for (const revision of [1, 2]) {
    const remote = revision === 2 ? system : undefined;
    for (const stage of ["TRANSCRIBE_MIC", "TRANSCRIBE_SYSTEM"]) {
      await prisma.meetingStage.create({
        data: {
          meetingId,
          revision,
          stage,
          result: stage === "TRANSCRIBE_MIC" ? mic : remote,
          dispatch: { create: {} },
        },
      });
    }
  }
  const save = (result) =>
    prisma.meetingStage.update({
      where: {
        meetingId_revision_stage: {
          meetingId,
          revision: 1,
          stage: "TRANSCRIBE_SYSTEM",
        },
      },
      data: { result },
    });
  await dispatchDue();
  assert.equal(await transcribeQueue.getJob(queueId(1)), undefined);
  assert.equal(await transcribeQueue.getJob(queueId(2)), undefined);
  await save({ utterances: "bad" });
  await dispatchDue();
  assert.equal(await transcribeQueue.getJob(queueId(1)), undefined);
  await save(system);
  await Promise.all([dispatchDue(), dispatchDue()]);
  const job = await transcribeQueue.getJob(queueId(1));
  assert.equal(job?.data.sessionId, id);
  assert.deepEqual(await fetchAndTranscribeAudio(job.data), {
    ch0Result: mic,
    ch1Result: system,
    revision: 1,
  });
  const runtime = await prisma.meetingRuntime.findUniqueOrThrow({ where });
  assert.equal(runtime.deleteBy.getTime(), deleteBy.getTime());
  assert.equal(
    await prisma.meetingStage.count({
      where: {
        meetingId,
        revision: 1,
        stage: { in: ["TRANSCRIBE_MIC", "TRANSCRIBE_SYSTEM"] },
        attempts: 1,
      },
    }),
    2
  );
  console.log("Verified post-purge recovery from both saved channels only");
}
