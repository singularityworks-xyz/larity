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
const statuses = [];
const summaryJobs = [];
let failCleanup = false;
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
      },
    },
  },
}));
mock.module(`${root}/packages/db/redis/index.ts`, () => ({
  getRedisClient: () => ({
    lrange: async () => [JSON.stringify(liveUtterance)],
    get: async () => null,
  }),
}));
mock.module(`${root}/packages/infra/s3/index.ts`, () => ({
  createS3Client: () => ({
    send: async ({ input }) => ({
      Body: {
        transformToByteArray: async () =>
          new Uint8Array([input.Key.includes("ch1") ? 1 : 0]),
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
  audioCleanupQueue: {
    add: () => {
      if (failCleanup) {
        throw new Error("simulated cleanup enqueue failure");
      }
    },
  },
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
    data: { sessionId: "s", orgId: "org", meetingId: "m", s3Prefix: "org/s" },
  });
beforeEach(() => {
  failRemoteAudio = false;
  failCleanup = false;
  sentAudio.splice(0);
  storedTranscripts.splice(0);
  statuses.splice(0);
  summaryJobs.splice(0);
});
test("client channel STT failure discards available live client transcript and completes", async () => {
  failRemoteAudio = true;
  const result = await run();
  const persisted = storedTranscripts.at(-1);
  console.log(
    "actual channel failure",
    JSON.stringify({
      liveClientTranscriptAvailable: true,
      result,
      statuses,
      summaryJobs: summaryJobs.length,
      transcript: persisted.map(({ channel, text }) => ({ channel, text })),
    })
  );
  expect(result.success).toBe(true);
  check(
    "channel",
    persisted.map((u) => u.channel),
    [0],
    [0, 1]
  );
  expect(statuses).toEqual(["processing", "done"]);
  console.log(
    "expected recover channel-1 transcript or publish explicitly partial and retry channel 1"
  );
});
test("optional cleanup failure reruns both STT channels and queues duplicate summaries", async () => {
  failRemoteAudio = false;
  failCleanup = true;
  if (process.env.VERIFY_TARGET === "1") {
    expect((await run()).success).toBe(true);
  } else {
    await expect(run()).rejects.toThrow("simulated cleanup enqueue failure");
  }
  failCleanup = false;
  await run();
  console.log(
    "actual retry after cleanup failure",
    JSON.stringify({
      sttCalls: sentAudio.length,
      transcriptWrites: storedTranscripts.length,
      statuses,
      summaryJobAdds: summaryJobs,
    })
  );
  check(
    "retry",
    [sentAudio.length, storedTranscripts.length, summaryJobs.length],
    [4, 2, 2],
    [2, 1, 1]
  );
});
