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
        revision: 1,
        deleteBy: new Date(Date.now() + 3_600_000),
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
      findUnique: async () => ({
        startedAt: new Date(1_800_000_000_000),
        client: { name: "Client" },
        participants: [],
      }),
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
  createS3Client: () => ({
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
  }),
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
mock.module(`${root}/packages/meeting-mode/src/index.ts`, () => ({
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
