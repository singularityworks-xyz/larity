import { expect, mock, test } from "bun:test";
import { check } from "../check.js";

const root = process.cwd();
const worker = `${root}/apps/workers/src`;
const source = `${worker}/jobs/summary`;
const quiet = {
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
const rows = {
  decision: [],
  task: [],
  openQuestion: [],
  importantPoint: [],
  transcriptUtterance: [],
};
const tables = Object.fromEntries(
  Object.entries(rows).map(([name, data]) => [
    name,
    {
      count: async () => data.length,
      findMany: async () => data.slice().sort((a, b) => b.version - a.version),
      deleteMany: () => {
        if (name === "transcriptUtterance") {
          for (const row of data) {
            vectors.delete(row.id);
          }
        }
        data.splice(0);
      },
      create: ({ data: row }) => {
        const created = { ...row, id: `${name}-new-${data.length + 1}` };
        data.push(created);
        return created;
      },
    },
  ])
);
const statuses = [];
const embedded = [];
const vectors = new Set();
const utterances = [
  {
    id: "s:ch0:0-8",
    speaker: "Host",
    text: "The agreed delivery date changed today",
    timestamp: 0,
    duration: 8,
    channel: 0,
  },
  {
    id: "s:ch0:9-17",
    speaker: "Host",
    text: "The new budget needs review",
    timestamp: 9,
    duration: 8,
    channel: 0,
  },
];
let failIndex = false;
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
  ...tables,
  meetingStage: stageStore,
  meetingRuntime: {
    updateMany: async () => ({ count: 1 }),
    update: async () => ({}),
  },
  meeting: {
    updateMany: async () => ({ count: 1 }),
    findUnique: async () => ({
      runtime: { revision: 1 },
      id: "m",
      clientId: "c",
      title: "Review",
      client: { name: "Client" },
      participants: [],
    }),
    update: async () => ({}),
  },
  transcript: {
    findUnique: async () => ({ content: JSON.stringify(utterances) }),
  },
  $queryRaw: async () =>
    rows.decision
      .filter((d) => d.embedding)
      .map((d) => ({ id: d.id, embedding: "[1,0]" })),
  $executeRaw: (_sql, _meetingId, _clientId, payload) => {
    for (const row of JSON.parse(payload)) {
      const id = `utterance-${rows.transcriptUtterance.length}`;
      rows.transcriptUtterance.push({ ...row, id });
      if (row.embedding) {
        vectors.add(id);
      }
    }
    return Promise.resolve(1);
  },
  $executeRawUnsafe: (sql, _vector, id) => {
    if (sql.includes("transcript_utterances")) {
      vectors.add(id);
    }
    return 1;
  },
  $transaction: async (callback) => callback(fakeDb),
};
mock.module(`${root}/packages/db/src/client.ts`, () => ({ prisma: fakeDb }));
mock.module(`${worker}/runtime/worker.ts`, () => ({
  BaseWorker: class {
    log = quiet;
  },
}));
mock.module(`${worker}/runtime/job-status.ts`, () => ({
  setJobStatus: (_sid, _step, status) => {
    statuses.push(status);
  },
  publishMeetingProcessed: () => {
    statuses.push("published complete");
  },
  cleanupMeetingStateKeys: () => Promise.resolve(),
}));
mock.module(`${worker}/runtime/gemini.ts`, () => ({
  ai: {
    models: {
      embedContent: ({ contents }) => {
        embedded.push(contents);
        if (failIndex && contents === utterances[0].text) {
          throw new Error("synthetic embedding outage");
        }
        return {
          embeddings: [{ values: Array.from({ length: 768 }, () => 1) }],
        };
      },
    },
  },
}));
mock.module(`${source}/commitments.ts`, () => ({
  getSessionLedger: async () => ({
    commitments: [],
    revisions: [
      {
        original: utterances[0].text,
        remaining: "",
        startOffset: 0,
        duration: 8,
        channel: 0,
      },
    ],
  }),
  getCommitmentEmbedding: () => [],
}));
mock.module(`${source}/extraction-llm.ts`, () => ({
  extractInsightsFromTranscriptChunk: (text) => {
    expect(text).not.toContain(utterances[0].text);
    expect(text).toContain(utterances[1].text);
    return Promise.resolve({
      decisions: [
        { title: "Delivery", content: "Delivery Friday", tags: [] },
        { title: "Delivery", content: "Delivery Friday", tags: [] },
      ],
      tasks: [{ title: "Send proposal", priority: "MEDIUM" }],
      openQuestions: [],
      importantPoints: [
        { content: "Check date with client", category: "RISK" },
        { content: "Check date with client", category: "RISK" },
      ],
    });
  },
}));
mock.module(`${source}/final-analysis-llm.ts`, () => ({
  generateMeetingAnalysis: async () => ({}),
}));
const { SummaryWorker } = await import(`${source}/summary.worker.ts`);
const runWorker = () =>
  new SummaryWorker().process({
    data: { meetingId: "m", sessionId: "s", orgId: "org" },
  });
test("review reprobes: edited records, repeat embeddings, incomplete search index", async () => {
  rows.decision.push(
    {
      id: "d1",
      version: 1,
      decisionRef: "persisted-ref",
      status: "SUPERSEDED",
      embedding: true,
    },
    {
      id: "d2",
      version: 2,
      decisionRef: "persisted-ref",
      status: "REVOKED",
      title: "Human correction",
    }
  );
  rows.task.push({
    id: "task-original",
    title: "Send proposal",
    status: "DONE",
  });
  rows.openQuestion.push({
    id: "q-original",
    question: "Human-added question",
    status: "RESOLVED",
  });
  rows.transcriptUtterance.push({ ...utterances[0], id: "old-searchable-row" });
  vectors.add("old-searchable-row");
  failIndex = true;
  const result = await runWorker().catch((error) => {
    if (
      error instanceof Error &&
      error.message === "synthetic embedding outage"
    ) {
      expect(statuses).toContain("failed");
      return { success: false };
    }
    throw error;
  });
  console.log(
    "actual review",
    JSON.stringify({
      decisions: rows.decision.map(
        ({ decisionRef, version, title, status }) => ({
          decisionRef,
          version,
          title,
          status,
        })
      ),
      tasks: rows.task.map(({ title, status }) => ({ title, status })),
      questions: rows.openQuestion.length,
    })
  );
  console.log(
    "actual index",
    JSON.stringify({
      statuses,
      embeddedRows: vectors.size,
      storedRows: rows.transcriptUtterance.length,
      result,
    })
  );
  console.log("actual embedding requests", JSON.stringify(embedded));
  check(
    "versions",
    rows.decision.map((d) => [d.version, d.status]),
    [
      [1, "SUPERSEDED"],
      [2, "REVOKED"],
    ],
    [
      [1, "SUPERSEDED"],
      [2, "REVOKED"],
    ]
  );
  check("task", rows.task[0]?.status, "DONE", "DONE");
  check(
    "question",
    rows.openQuestion.map((q) => q.status),
    ["RESOLVED"],
    ["RESOLVED"]
  );
  check(
    "index",
    result.success &&
      rows.transcriptUtterance.some(
        (row) => row.text === utterances[0].text && row.embedding === null
      ) &&
      statuses.includes("published complete"),
    true,
    true
  );
  check("embedding", new Set(embedded).size === embedded.length, true, true);
});
