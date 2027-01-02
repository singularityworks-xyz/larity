import { beforeEach, expect, mock, test } from "bun:test";
import { check } from "../check.js";

const root = process.cwd();
const worker = `${root}/apps/workers/src`;
const quiet = {
  debug() {
    /* fixture */
  },
  info() {
    /* fixture */
  },
  warn() {
    /* fixture */
  },
  error() {
    /* fixture */
  },
};
const sentAudio = [];
const storedTranscripts = [];
const reviewedTurns = [];
const statuses = [];
const summaryJobs = [];
let stages = [];
let runtime;
let interrupt;
let storageClients;
let failRemoteAudio = false;
const humanSaid = "The client requires approval before any delivery";
const liveUtterance = {
  id: "s:live:client",
  speaker: "Client",
  timestamp: 1_800_000_000_000,
  text: humanSaid,
  startOffset: 0,
  duration: 2,
  channel: 1,
};
mock.module(`${root}/packages/db/src/client.ts`, () => ({
  prisma: {
    canonicalTurn: {
      findMany: async () => [
        {
          ...liveUtterance,
          turnId: liveUtterance.id,
          revision: 1,
          offsetSamples: 0n,
          lengthSamples: 32_000,
          speaker: {
            speechTimestamp: liveUtterance.timestamp,
            name: "Client",
            type: "EXTERNAL",
          },
        },
      ],
    },
    $transaction(callback) {
      return callback(this);
    },
    $queryRaw: async () => [{ id: "transcript" }],
    $executeRaw: (_parts, _id, payload) => {
      reviewedTurns.push(...JSON.parse(payload));
    },
    meetingRuntime: {
      update: async () => ({}),
      findFirstOrThrow: () => ({
        state: "SEALED",
        revision: 1,
        deleteBy: new Date(Date.now() + 3_600_000),
        ...runtime,
        stages,
        manifest: { version: 1, finalSamples: [1, 1] },
        segments: [0, 1].map((channel) => ({
          channel,
          offsetSamples: 0n,
          lengthSamples: 1,
          objectKey: `org/m/1/${channel}/ch${channel}`,
        })),
      }),
    },
    meetingStage: {
      upsert: async () => ({}),
      update: ({ where, data }) =>
        Object.assign(
          stages.find((t) => t.stage === where.meetingId_revision_stage.stage),
          data
        ),
      updateMany: ({ data }) => {
        for (const t of stages) {
          Object.assign(t, data);
        }
      },
    },
    meeting: {
      findUnique: () => {
        if (interrupt) {
          throw new Error("Interrupted before merging");
        }
        return {
          startedAt: new Date(1_800_000_000_000),
          client: { name: "Client", members: [] },
          participants: [],
        };
      },
    },
    transcript: {
      upsert: ({ create }) => {
        storedTranscripts.push(JSON.parse(create.content));
        return { id: "transcript" };
      },
      findUniqueOrThrow: async () => ({
        content: JSON.stringify(storedTranscripts.at(-1)),
        duration: 2,
      }),
    },
    transcriptReview: {
      findUnique: async () => null,
      create: async ({ data }) => data,
    },
  },
}));
mock.module(`${root}/packages/db/redis/index.ts`, () => ({
  getRedisClient: () => ({
    get: async () => null,
  }),
}));
mock.module(`${root}/packages/infra/s3/index.ts`, () => ({
  createS3Client: () => {
    storageClients++;
    return {
      send: async ({ input }) => ({
        ContentLength: 2,
        Body: {
          transformToByteArray: async () =>
            new Uint8Array([input.Key.includes("ch1") ? 1 : 0, 0]),
        },
      }),
      destroy() {
        /* fixture */
      },
    };
  },
  GetObjectCommand: class {
    input;
    constructor(input) {
      this.input = input;
    }
  },
  getS3Config: () => ({ bucket: "fixture" }),
}));
mock.module(`${root}/packages/stt/src/index.ts`, () => ({
  transcribeAudioBuffer: (buffer) => {
    const channel = buffer[0];
    sentAudio.push(channel);
    if (channel === 1 && failRemoteAudio) {
      return Promise.reject(new Error("simulated client channel STT outage"));
    }
    return Promise.resolve({
      utterances: [
        {
          start: 0,
          end: 2,
          speaker: 0,
          confidence: 0.94,
          text: channel === 1 ? humanSaid : "I am ready to discuss timing",
        },
      ],
    });
  },
}));
mock.module(`${worker}/runtime/worker.ts`, () => ({
  BaseWorker: class {
    log = quiet;
  },
}));
mock.module(`${worker}/runtime/job-status.ts`, () => ({
  setJobStatus: (_sessionId, _step, status) => {
    statuses.push(status);
  },
}));
mock.module(`${root}/packages/jobs/src/index.ts`, () => ({
  clientPersonaQueue: { add: () => Promise.resolve() },
  summaryQueue: {
    add: (...args) => {
      summaryJobs.push(args);
    },
  },
}));
mock.module(`${root}/packages/meeting-mode/src/logger.ts`, () => ({
  createMeetingModeLogger: () => quiet,
}));
const offline = await import(
  `${root}/packages/meeting-mode/src/transcript/speakers/offline-correlation.ts`
);
const { readSpeakerMappings } = await import(
  `${root}/packages/meeting-mode/src/transcript/speakers/mappings.ts`
);
mock.module(`${root}/packages/meeting-mode/src/index.ts`, () => ({
  readSpeakerMappings,
  processOfflineCorrelation: offline.processOfflineCorrelation,
}));
const { TranscribeWorker } = await import(
  `${worker}/jobs/transcribe/transcribe.worker.ts`
);
const run = () =>
  new TranscribeWorker().process({
    id: "transcribe-id",
    data: { sessionId: "s", orgId: "org", meetingId: "m", s3Prefix: "org/m" },
  });
beforeEach(() => {
  failRemoteAudio = false;
  runtime = {};
  interrupt = false;
  storageClients = 0;
  stages = ["TRANSCRIBE_MIC", "TRANSCRIBE_SYSTEM"].map((stage) => ({
    stage,
    revision: 1,
  }));
  sentAudio.splice(0);
  storedTranscripts.splice(0);
  reviewedTurns.splice(0);
  statuses.splice(0);
  summaryJobs.splice(0);
});
test("a failed remote channel blocks handoff and retries only that channel", async () => {
  failRemoteAudio = true;
  await expect(run()).rejects.toThrow("simulated client channel STT outage");
  expect(storedTranscripts).toHaveLength(0);
  expect(reviewedTurns).toHaveLength(0);
  expect(summaryJobs).toHaveLength(0);
  failRemoteAudio = false;
  await run();
  expect(sentAudio).toEqual([0, 1, 1]);
  const channels = storedTranscripts[0].map((u) => u.channel);
  check("channel", channels, [0, 1], [0, 1]);
  expect(reviewedTurns.map(({ turn }) => turn.text)).toEqual(
    storedTranscripts[0].map(({ text }) => text)
  );
  expect(summaryJobs).toHaveLength(1);
});
test("duplicate delivery skips completed transcription and summary", async () => {
  await run();
  await run();
  check(
    "retry",
    [sentAudio.length, storedTranscripts.length, summaryJobs.length],
    [2, 1, 1],
    [2, 1, 1]
  );
});

test("a crash after both checkpoints can merge the saved text after purge", async () => {
  interrupt = true;
  await expect(run()).rejects.toThrow("Interrupted before merging");
  expect(stages.every((t) => t.result && !t.finishedAt)).toBe(true);
  expect(storedTranscripts).toHaveLength(0);
  interrupt = false;
  runtime.deleteBy = new Date(0);
  stages.push({ stage: "CLEANUP", revision: 1, finishedAt: new Date() });
  await run();
  await run();
  expect(storageClients).toBe(1);
  expect(sentAudio).toEqual([0, 1]);
  expect(storedTranscripts).toHaveLength(1);
  expect(storedTranscripts[0].map((s) => s.channel)).toEqual([0, 1]);
  expect(summaryJobs).toHaveLength(1);
});

test("two valid silent results need no audio path, even at the retention boundary", async () => {
  runtime.deleteBy = new Date(Date.now() + 300_000);
  for (const task of stages) {
    task.result = { utterances: [] };
  }
  await run();
  expect(storedTranscripts).toEqual([[]]);
  expect(storageClients).toBe(0);
  expect(sentAudio).toHaveLength(0);
});

test("an expired or inconsistent pair cannot reach storage, transcription or summary", async () => {
  runtime.deleteBy = new Date(0);
  stages[0].result = { utterances: [] };
  const valid = {
    text: "spoken",
    speaker: 1,
    start: 0,
    end: 1,
    confidence: 0.9,
  };
  for (const result of [
    null,
    {},
    { utterances: "missing" },
    ...[
      null,
      {},
      { ...valid, start: -1 },
      { ...valid, end: 0 },
      { ...valid, text: " " },
      { ...valid, speaker: -2 },
      { ...valid, confidence: 7 },
      { ...valid, words: [{}] },
    ].map((u) => ({ utterances: [u] })),
  ]) {
    stages[1].result = result;
    await expect(run()).rejects.toThrow();
  }
  runtime.deleteBy = new Date(Date.now() + 3_600_000);
  stages[1].result = null;
  stages.push({ stage: "CLEANUP", revision: 1, finishedAt: new Date() });
  await expect(run()).rejects.toThrow("Recording retention elapsed");
  stages.pop();
  runtime.deleteBy = new Date(0);
  stages[1].result = { utterances: [valid] };
  for (const state of ["READY", "PARTIAL", "FAILED"]) {
    runtime.state = state;
    await expect(run()).rejects.toThrow();
  }
  runtime.state = "SEALED";
  stages[1].revision = 2;
  await expect(run()).rejects.toThrow();
  stages[1].revision = 1;
  stages[1].finishedAt = new Date();
  await expect(run()).rejects.toThrow();
  expect(storageClients).toBe(0);
  expect(sentAudio).toHaveLength(0);
  expect(storedTranscripts).toHaveLength(0);
  expect(summaryJobs).toHaveLength(0);
});
