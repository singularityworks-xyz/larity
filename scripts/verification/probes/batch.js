import { mock } from "bun:test";
import { deepStrictEqual, rejects } from "node:assert/strict";
import { resolveSync as bunResolveSync } from "bun";
import { check } from "../check.js";

const { processOfflineCorrelation } = await import(
  `${process.cwd()}/packages/meeting-mode/src/transcript/speakers/offline-correlation.ts`
);
const root = process.cwd();
const { readSpeakerMappings } = await import(
  `${root}/packages/meeting-mode/src/transcript/speakers/mappings.ts`
);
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
  queuedMembers = [],
  saved = [],
  calls = [];
const redis = {
  get: () =>
    JSON.stringify({
      teamMembers: [{ userId: "outsider", name: "Foreign Host", role: "host" }],
      vadHistory: [
        {
          userId: "outsider",
          type: "vad_speaking",
          role: "host",
          adjustedTs: live.timestamp,
        },
      ],
      speakerMappings: { 1000: "unverified" },
    }),
  set: async (_k, v) => statuses.push(v),
};
mockPackage("@larity/db/redis", { redis, getRedisClient: () => redis });
mockPackage("@larity/db/transcript-review", {
  prepareTranscriptReview: async () => undefined,
});
const stages = ["TRANSCRIBE_MIC", "TRANSCRIBE_SYSTEM"].map((stage) => ({
  stage,
  revision: 1,
}));
mockPackage("@larity/db/client", {
  prisma: {
    canonicalTurn: {
      findMany: async () => [
        {
          ...live,
          turnId: live.utteranceId,
          channel: 1,
          revision: 1,
          offsetSamples: 0n,
          lengthSamples: 16_000,
          speaker: { ...live.speaker, speechTimestamp: live.timestamp },
        },
      ],
    },
    $transaction(callback) {
      return callback(this);
    },
    meetingRuntime: {
      update: async () => ({}),
      findFirstOrThrow: () => ({
        revision: 1,
        state: "SEALED",
        deleteBy: new Date(Date.now() + 3_600_000),
        stages,
        manifest: { version: 1, finalSamples: [1, 1] },
        segments: [0, 1].map((channel) => ({
          channel,
          offsetSamples: 0n,
          lengthSamples: 1,
          objectKey: `o/m/1/${channel}/ch${channel}`,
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
      findUnique: ({ where }) => {
        deepStrictEqual(where, {
          id: "m",
          client: { orgId: "o" },
          runtime: { sessionId: "s" },
        });
        return {
          client: {
            name: "Customer",
            members: [{ id: "verified", name: "Ari Lee" }],
          },
          participants: [],
          speakerMappings: {
            1000: "verified",
            1001: "other-client",
            1002: { malformed: true },
            spk_1003: "verified",
          },
        };
      },
    },
    transcript: {
      upsert: async (q) => saved.push(...JSON.parse(q.create.content)),
    },
  },
});
mockPackage("@larity/jobs", {
  summaryQueue: { add: async (k) => jobs.push(k) },
  clientPersonaQueue: {
    add: (k, data) => {
      jobs.push(k);
      queuedMembers.push(data.clientMemberId);
    },
  },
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
      ContentLength: 2,
      Body: {
        transformToByteArray: async () =>
          new Uint8Array([c.input.Key.includes("ch0") ? 0 : 1, 0]),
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
    if (b[0] === 1 && calls.length === 2) {
      return Promise.reject(new Error("simulated retryable provider error"));
    }
    return Promise.resolve({
      utterances: [
        {
          text: b[0] === 1 ? live.text : "Here is the offer.",
          speaker: 0,
          confidence: 0.94,
          start: 0,
          end: 1,
        },
      ],
    });
  },
});
mockPackage("meeting-mode", { processOfflineCorrelation, readSpeakerMappings });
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
const run = () =>
  new TranscribeWorker().process({
    id: "j",
    data: { sessionId: "s", orgId: "o", meetingId: "m", s3Prefix: "o/m" },
  });
await rejects(run(), /retryable provider error/);
deepStrictEqual(saved, []);
deepStrictEqual(jobs, []);
const result = await run();
deepStrictEqual(calls, [0, 1, 1]);
deepStrictEqual(queuedMembers, ["verified"]);
deepStrictEqual(saved[0].speaker, "Host");
deepStrictEqual(
  saved.map((u) => u.clientMemberId),
  [undefined, "verified"]
);
deepStrictEqual(saved[1].speaker, "Ari Lee");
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
  ["Here is the offer.", live.text],
  ["Here is the offer.", live.text]
);
