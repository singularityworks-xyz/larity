import { expect, mock, test } from "bun:test";
import { check } from "../check.js";

const root = process.cwd();
const worker = `${root}/apps/workers/src`;
const summary = `${worker}/jobs/summary`;
const { redisKeys } = await import(`${root}/packages/db/redis/keys.ts`);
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
const commitments = [
  {
    id: "commitment",
    utteranceId: "s:ch0:0-2",
    embedding: [1, 0],
    speaker: { name: "Host", speakerId: "host", type: "TEAM" },
    statement: "I will schedule the required audit",
  },
];
const raw = JSON.stringify(commitments);
const tracked = new Map([[redisKeys.meetingCommitment("s"), raw]]);
const bucket = new Map([
  ["o/s/session_state.json", JSON.stringify({ commitments })],
]);
const db = [];
const status = [];
const objectReads = [];
const emptyTable = {
  count: async () => 0,
  deleteMany: () => Promise.resolve(),
  findMany: async () => [],
};
const checkpoint = { result: null, finishedAt: null };
const stageStore = {
  findFirst: async () => ({ revision: 1 }),
  findUnique: () => ({ ...checkpoint }),
  create: async () => ({}),
  updateMany: ({ where, data }) => {
    if (where.stage === "SUMMARY") {
      Object.assign(checkpoint, data);
    }
    return { count: 1 };
  },
  update: ({ where, data }) => {
    if (where?.meetingId_revision_stage?.stage === "SUMMARY") {
      Object.assign(checkpoint, data);
    }
    return true;
  },
};
const fakeDb = {
  $queryRaw: async () => [],
  meetingRuntime: {
    updateMany: async () => ({ count: 1 }),
    update: async () => ({}),
    findFirstOrThrow: () => ({
      meetingId: "m",
      meeting: { clientId: "c" },
      revision: 1,
      alertContract: null,
      manifest: { commitments },
    }),
  },
  meetingStage: stageStore,
  decision: emptyTable,
  task: emptyTable,
  openQuestion: emptyTable,
  importantPoint: {
    findMany: async () => db,
    count: async () => db.length,
    deleteMany: () => {
      db.splice(0);
    },
    create: ({ data }) => {
      db.push(data);
      return { id: "committed-point" };
    },
  },
  transcript: {
    findUnique: async () => ({
      content: JSON.stringify([
        {
          id: "s:ch0:0-2",
          speaker: "Host",
          channel: 0,
          text: "Will do",
          timestamp: 0,
          duration: 2,
        },
      ]),
    }),
  },
  transcriptUtterance: emptyTable,
  meeting: {
    updateMany: async () => ({ count: 1 }),
    findUnique: async () => ({
      runtime: { revision: 1 },
      clientId: "c",
      client: { name: "Client" },
      participants: [],
    }),
    update: () => Promise.resolve(),
  },
  $executeRawUnsafe: () => Promise.resolve(),
  $transaction: async (cb) => cb(fakeDb),
};
mock.module(`${root}/packages/db/src/client.ts`, () => ({ prisma: fakeDb }));
mock.module(`${root}/packages/db/redis/index.ts`, () => {
  const redis = {
    get: async (key) => tracked.get(key) ?? null,
    set: (key, value) => {
      tracked.set(key, value);
      status.push(value);
    },
    del: (...keys) => {
      for (const key of keys) {
        tracked.delete(key);
      }
    },
    publish: () => Promise.resolve(),
    srem: () => Promise.resolve(),
  };
  return { redis, getRedisClient: () => redis };
});
mock.module(`${root}/packages/infra/s3/index.ts`, () => {
  class GetObjectCommand {
    input;
    constructor(input) {
      this.input = input;
    }
  }

  class DeleteObjectCommand {
    input;
    constructor(input) {
      this.input = input;
    }
  }
  return {
    ListObjectsV2Command: class extends GetObjectCommand {},
    DeleteObjectsCommand: class extends GetObjectCommand {},
    GetObjectCommand,
    DeleteObjectCommand,
    getS3Config: () => ({ bucket: "fixture" }),
    createS3Client: () => ({
      send: (command) => {
        const key = command.input.Key;
        if (command instanceof DeleteObjectCommand) {
          bucket.delete(key);
          return {};
        }
        objectReads.push(key);
        const data = bucket.get(key);
        return data
          ? {
              Body: {
                transformToByteArray: async () =>
                  new TextEncoder().encode(data),
              },
            }
          : {};
      },
      destroy() {
        /* fixture */
      },
    }),
  };
});
const settleSealedMeeting = mock(async () => ({
  revisions: [{ utteranceId: "s:ch0:0-2", remaining: "" }],
}));
mock.module(`${root}/packages/meeting-mode/src/index.ts`, () => ({
  settleSealedMeeting,
  unpackEmbeddingFromBase64: () => [],
}));
mock.module(`${worker}/runtime/worker.ts`, () => ({
  BaseWorker: class {
    log = quiet;
  },
}));
mock.module(`${worker}/runtime/gemini.ts`, () => ({ ai: {} }));
mock.module(`${summary}/extraction-llm.ts`, () => ({
  extractInsightsFromTranscriptChunk: async () => ({
    decisions: [],
    tasks: [],
    openQuestions: [],
    importantPoints: [],
  }),
}));
mock.module(`${summary}/final-analysis-llm.ts`, () => ({
  generateMeetingAnalysis: async () => ({}),
}));
mock.module("@larity/db/meeting-runtime", () => ({
  currentAlertContract: () =>
    process.env.LIVE_ALERT_MODE === "grouped" ? "grouped-v1" : "baseline-v1",
}));
const { SummaryWorker } = await import(`${summary}/summary.worker.ts`);
const { AudioCleanupWorker } = await import(
  `${worker}/jobs/audio-cleanup/audio-cleanup.worker.ts`
);
const summaryJob = {
  data: { sessionId: "s", orgId: "o", meetingId: "m" },
};
const cleanupJob = { data: { sessionId: "s", orgId: "o", s3Prefix: "o/m" } };
test("sealed commitments survive audio cleanup and summary replay", async () => {
  await new SummaryWorker().process(summaryJob);
  const before = db.map((item) => item.content);
  expect(before).toEqual(["I will schedule the required audit"]);
  expect(tracked.has(redisKeys.meetingCommitment("s"))).toBe(false);
  expect(bucket.has("o/s/session_state.json")).toBe(true);
  await new AudioCleanupWorker().process(cleanupJob);
  if (process.env.VERIFY_TARGET !== "1") {
    expect(bucket.has("o/s/session_state.json")).toBe(false);
  }
  const result = await new SummaryWorker().process(summaryJob);
  console.log(
    "actual commitment replay",
    JSON.stringify({ before, after: db, objectReads, result, status })
  );
  check(
    "replay",
    db.map((item) => item.content),
    before,
    before
  );
  expect(result.success).toBe(true);
  console.log(
    "expected original ledger commitment remains retrievable and survives summary replay"
  );
});

test("only grouped jobs project recovered corrections from the scheduled review", async () => {
  expect(settleSealedMeeting).not.toHaveBeenCalled();
  const { getSessionLedger } = await import(`${summary}/commitments.ts`);
  process.env.LIVE_ALERT_MODE = "grouped";
  try {
    const ledger = await getSessionLedger("o", "s", 1);
    expect(settleSealedMeeting).toHaveBeenCalledWith(
      {
        orgId: "o",
        sessionId: "s",
        meetingId: "m",
        clientId: "c",
        revision: 1,
      },
      {
        commitmentUtteranceIds: new Set([commitments[0].utteranceId]),
        onCommitmentSource: expect.any(Function),
      }
    );
    expect(ledger.sources).toEqual([]);
    expect(ledger.commitments).toEqual([]);
    expect(commitments).toHaveLength(1);
  } finally {
    delete process.env.LIVE_ALERT_MODE;
  }
});
