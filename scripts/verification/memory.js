import { mock } from "bun:test";
import { deepStrictEqual, rejects, strictEqual } from "node:assert/strict";
import { prisma } from "@larity/db/client";
import {
  claimMeeting,
  drainMeeting,
  importTranscriptRuntime,
  sealMeeting,
} from "@larity/db/meeting-runtime";
import { summaryQueue } from "@larity/jobs";
import { dispatchDue } from "../../apps/workers/src/runtime/outbox";

for (const key of ["DATABASE_URL", "REDIS_URL"]) {
  strictEqual(new URL(process.env[key]).hostname, "127.0.0.1");
}
strictEqual(new URL(process.env.DATABASE_URL).password, "fixture");

const base = `${process.cwd()}/apps/workers/src`;
const source = `${base}/jobs/summary`;
const log = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
mock.module(`${base}/runtime/worker.ts`, () => ({
  BaseWorker: class {
    log = log;
  },
}));
let complete = 0;
mock.module(`${base}/runtime/job-status.ts`, () => ({
  setJobStatus: async () => true,
  publishMeetingProcessed: () => ++complete,
  cleanupMeetingStateKeys: async () => true,
}));
let extractionCalls = 0;
let failIndex = true;
const text = "We agree to deliver this on Friday";
mock.module(`${source}/extraction-llm.ts`, () => ({
  extractInsightsFromTranscriptChunk: () => {
    extractionCalls++;
    return {
      decisions: [{ title: "New", content: "Proposal", tags: [] }],
      tasks: [{ title: "Send revised outline", priority: "MEDIUM" }],
      importantPoints: [
        { content: "No longer current", category: "COMMITMENT" },
      ],
      openQuestions: [],
    };
  },
}));
mock.module(`${source}/final-analysis-llm.ts`, () => ({
  generateMeetingAnalysis: async () => ({ headline: "Notes" }),
}));
mock.module(`${source}/embeddings.ts`, () => ({
  usableEmbedding: (vector) =>
    vector.length === 768 && vector.every(Number.isFinite),
  generateEmbedding: (value) => {
    if (failIndex && value === text) {
      return Promise.reject(new Error("index offline"));
    }
    return Promise.resolve(
      Array.from({ length: 768 }, (_, i) => Number(i === 0))
    );
  },
}));
const { SummaryWorker } = await import(`${source}/summary.worker.ts`);
const { TranscribeWorker } = await import(
  `${base}/jobs/transcribe/transcribe.worker.ts`
);
const org = await prisma.org.create({
  data: { slug: crypto.randomUUID(), name: "memory" },
});
const client = await prisma.client.create({
  data: { name: "Client", slug: "memory", orgId: org.id },
});
const meeting = await prisma.meeting.create({
  data: { title: "Review", clientId: client.id },
});
const scope = { meetingId: meeting.id, orgId: org.id };
const sessionId = crypto.randomUUID();
const where = { meetingId: meeting.id };
const lease = await claimMeeting(scope, "owner");
await prisma.meetingRuntime.update({ where, data: { sessionId } });
await drainMeeting(lease);
await sealMeeting(lease, {
  version: 1,
  finalSamples: [0, 0],
  commitments: [
    {
      id: "c",
      statement: "No longer current",
      status: "superseded",
      utteranceId: "t",
      speaker: { speakerId: "s", name: "Host", type: "TEAM" },
    },
  ],
});
const data = { ...scope, sessionId };
const row = { channel: 0, speaker: "Host", timestamp: 0, duration: 3, text };
const transcribe = new TranscribeWorker();
await transcribe.saveTranscriptToPostgres(meeting.id, [row], 1);
await transcribe.saveTranscriptToPostgres(
  meeting.id,
  [{ ...row, text: "retry" }],
  1
);
strictEqual(
  await prisma.meetingStage.count({
    where: {
      ...where,
      stage: { in: ["TRANSCRIBE_MIC", "TRANSCRIBE_SYSTEM"] },
      finishedAt: { not: null },
    },
  }),
  2
);
await prisma.importantPoint.create({
  data: {
    ...where,
    clientId: client.id,
    content: "Manual note",
    category: "INSIGHT",
  },
});
await dispatchDue();
const job = await summaryQueue.getJob(`summary-${meeting.id}-${sessionId}-1`);
strictEqual(job.data.meetingId, meeting.id);
await job.remove();
const manual = await prisma.decision.create({
  data: {
    ...where,
    clientId: client.id,
    title: "Edited",
    content: "Withdrawn",
    tags: [],
    status: "REVOKED",
    version: 2,
  },
});
await prisma.transcriptUtterance.create({
  data: { ...where, clientId: client.id, ...row, text: "old" },
});
const run = () => new SummaryWorker().process({ data });
const indexedRows = () =>
  prisma.$queryRaw`SELECT text, vector_dims(embedding) AS dims FROM transcript_utterances WHERE "meetingId"=${meeting.id}`;
strictEqual((await run()).success, true);
strictEqual(complete, 1);
deepStrictEqual(await indexedRows(), [{ text, dims: null }]);
await prisma.task.updateMany({ where, data: { status: "DONE" } });
failIndex = false;
await run();
await run();
strictEqual(extractionCalls, 1);
deepStrictEqual(await prisma.decision.findMany({ where }), [manual]);
strictEqual((await prisma.task.findFirstOrThrow({ where })).status, "DONE");
strictEqual(await prisma.task.count({ where }), 1);
strictEqual(
  (await prisma.meetingRuntime.findUniqueOrThrow({ where })).state,
  "READY"
);
deepStrictEqual(await indexedRows(), [{ text, dims: null }]);
const currentPoints = () =>
  prisma.importantPoint.findMany({
    where,
    select: { content: true, commitmentStatus: true },
    orderBy: { content: "asc" },
  });
deepStrictEqual(await currentPoints(), [
  { content: "Manual note", commitmentStatus: null },
  { content: "No longer current", commitmentStatus: "superseded" },
]);
await prisma.meeting.update({
  where: { id: meeting.id },
  data: { summary: { headline: "Human edit" } },
});
await prisma.meetingStage.create({
  data: { ...where, revision: 2, stage: "SUMMARY", dispatch: { create: {} } },
});
await new SummaryWorker().process({ data: { ...data, revision: 2 } });
strictEqual(extractionCalls, 2);
deepStrictEqual(await indexedRows(), [{ text, dims: 768 }]);
strictEqual((await currentPoints()).length, 2);
deepStrictEqual(
  (await prisma.meeting.findUniqueOrThrow({ where: { id: meeting.id } }))
    .summary,
  { headline: "Human edit" }
);
const silent = await prisma.meeting.create({
  data: { title: "Silent", clientId: client.id },
});
const silentId = crypto.randomUUID();
const silentScope = { ...scope, meetingId: silent.id };
const owner = await claimMeeting(silentScope, "owner");
await prisma.meetingRuntime.update({
  where: { meetingId: silent.id },
  data: { sessionId: silentId },
});
await drainMeeting(owner);
await sealMeeting(owner, { version: 1, finalSamples: [0, 0], commitments: [] });
await transcribe.saveTranscriptToPostgres(silent.id, [], 1);
await new SummaryWorker().process({
  data: { ...silentScope, sessionId: silentId },
});
strictEqual(
  (
    await prisma.meetingRuntime.findUniqueOrThrow({
      where: { meetingId: silent.id },
    })
  ).state,
  "PARTIAL"
);
strictEqual(
  await prisma.meetingStage.count({
    where: { meetingId: silent.id, stage: "SUMMARY", finishedAt: null },
  }),
  0
);
const imported = await prisma.meeting.create({
  data: {
    title: "Imported",
    clientId: client.id,
    status: "ENDED",
    transcript: { create: { content: JSON.stringify([row]) } },
  },
});
const importScope = { meetingId: imported.id, orgId: org.id };
await rejects(importTranscriptRuntime({ ...importScope, orgId: "other" }));
const first = await importTranscriptRuntime(importScope);
deepStrictEqual(await importTranscriptRuntime(importScope), first);
strictEqual(
  (
    await prisma.meetingRuntime.findUniqueOrThrow({
      where: { meetingId: imported.id },
    })
  ).state,
  "PROCESSING"
);
const before = complete;
await run();
strictEqual(complete, before);
console.log(
  "Verified durable summary dispatch, one extraction, edited records and atomic search recovery"
);
await prisma.$disconnect();
process.exit(0);
