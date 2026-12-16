import { mock } from "bun:test";
import { resolveSync as bunResolveSync } from "bun";
import { check } from "../check.js";

const { processOfflineCorrelation } = await import(
  `${process.cwd()}/packages/meeting-mode/src/transcript/speakers/offline-correlation.ts`
);
const root = process.cwd();
const src = `${root}/apps/workers/src`;
const mockPackage = (name, exports) =>
  mock.module(bunResolveSync(name, root), () => exports);
const live = {
  utteranceId: "s:1",
  text: "I reject the offer.",
  timestamp: Date.now(),
  startOffset: 0,
  duration: 1,
  speaker: {
    speakerId: "spk_1000",
    type: "EXTERNAL",
    name: "Client",
    diarizationIndices: [1000],
  },
};
const statuses = [],
  jobs = [],
  saved = [],
  calls = [];
const redis = {
  lrange: async () => [JSON.stringify(live)],
  get: async () => null,
  set: async (_k, v) => statuses.push(v),
};
mockPackage("@larity/db/redis", { redis, getRedisClient: () => redis });
mockPackage("@larity/db/client", {
  prisma: {
    meeting: { findUnique: async () => ({}) },
    transcript: {
      upsert: async (q) => saved.push(...JSON.parse(q.update.content)),
    },
  },
});
mockPackage("@larity/jobs", {
  summaryQueue: { add: async (k) => jobs.push(k) },
  clientPersonaQueue: { add: async (k) => jobs.push(k) },
  audioCleanupQueue: { add: async (k) => jobs.push(k) },
});
mockPackage("@larity/infra/s3", {
  getS3Config: () => ({ bucket: "b" }),
  GetObjectCommand: class {
    input;
    constructor(input) {
      this.input = input;
    }
  },
  createS3Client: () => ({
    send: async (c) => ({
      Body: {
        transformToByteArray: async () =>
          new Uint8Array([c.input.Key.includes("ch0") ? 0 : 1]),
      },
    }),
    destroy() {
      /* fixture */
    },
  }),
});
mockPackage("@larity/stt", {
  transcribeAudioBuffer: (b) => {
    calls.push(b[0]);
    if (b[0] === 1) {
      return Promise.reject(new Error("simulated retryable provider error"));
    }
    return Promise.resolve({
      utterances: [
        { text: "Here is the offer.", speaker: 0, start: 0, end: 1 },
      ],
    });
  },
});
mockPackage("meeting-mode", { processOfflineCorrelation });
mock.module(`${src}/runtime/worker.ts`, () => ({
  BaseWorker: class {
    log = {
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
  },
}));
const { TranscribeWorker } = await import(
  `${src}/jobs/transcribe/transcribe.worker.ts`
);
const result = await new TranscribeWorker().process({
  id: "j",
  data: { sessionId: "s", orgId: "o", meetingId: "m", s3Prefix: "o/s" },
});
console.log(
  JSON.stringify({
    calls,
    live: live.text,
    saved: saved.map((s) => s.text),
    statuses,
    jobs,
    result,
  })
);
check(
  "reply",
  saved.map((row) => row.text),
  ["Here is the offer."],
  ["Here is the offer.", live.text]
);
