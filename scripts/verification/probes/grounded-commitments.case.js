import { expect, mock, test } from "bun:test";

// Each probe runs in its own process. Keep the worker and sealed review real.
process.env.LIVE_ALERT_MODE = "grouped";
globalThis.fetch = () => {
  throw new Error("blocked network");
};
const scope = {
  meetingId: "m",
  revision: 1,
  sessionId: "r",
  orgId: "org",
  clientId: "client",
};
const speaker = {
  speakerId: "u",
  userId: "u",
  name: "Host",
  confidence: 1,
  type: "TEAM",
  diarizationIndices: [0],
  isCurrentUser: true,
};
const meeting = {
  participants: [{ userId: "u", user: { id: "u", name: "Host" } }],
  title: "Synthetic",
  client: { name: "Client" },
  clientId: "client",
};
const originals = [
  "I will call the client.",
  "I will send the invoices.",
  "I will waive that fee.",
  "I will close the account.",
  "I will send the release checklist.",
];
const profile = originals.map((text, i) => ({
  text,
  turnId: `u${i}`,
  offsetSamples: 16_000 * i * 10,
  lengthSamples: 16_000 * 5,
  channel: 0,
  speaker: { ...speaker, speechTimestamp: i * 10_000 },
  analysis: {
    state: i === 3 ? "unresolved" : "complete",
    version: 1,
    attempt: 1,
    ...(i === 2
      ? {
          outcome: {
            delivered: [
              {
                targetUserId: "u",
                category: "risky_commitment",
                claimIndex: 0,
                id: "hidden-private-review",
              },
            ],
          },
        }
      : {}),
  },
}));
profile[4].speaker = {
  ...speaker,
  type: "EXTERNAL",
  speakerId: "spk_1000",
  diarizationIndices: [1000],
  userId: undefined,
  isCurrentUser: false,
  speechTimestamp: 40_000,
};
profile[4].channel = 1;
const batch = profile.map((x, i) => ({
  speaker: x.speaker.name,
  type: x.speaker.type,
  id: `batch${i}`,
  text: x.text,
  timestamp: i * 10,
  channel: x.channel,
  duration: 5,
}));
const ledger = {
  commitments: [
    {
      id: "existing",
      statement: originals[0],
      status: "confirmed",
      speaker,
      utteranceId: "u0",
      topicId: "general",
      timestamp: 0,
      type: "general",
    },
  ],
  revisions: [],
};
let draft,
  saved,
  invoked = 0,
  owner = true;
const readReviewAnalysis = (actual) => {
  expect(actual).toEqual(scope);
  return profile;
};
mock.module("@larity/db/meeting-runtime", () => ({
  currentAlertContract: () => "grouped-v1",
  readTurnAnalysis: () => [],
  saveTurnAnalysis: () => false,
  saveSpeakerSignal: () => false,
  readReviewAnalysis,
  saveReviewAnalysis: () => {
    throw new Error("unexpected new review");
  },
}));
const empty = { count: () => 0 };
const transaction = {
  meetingStage: {
    updateMany: ({ data }) => {
      if (!owner || draft) {
        return { count: 0 };
      }
      draft = data.result;
      return { count: 1 };
    },
    create: () => undefined,
  },
  meeting: { updateMany: () => ({ count: 1 }) },
  importantPoint: {
    count: () => saved.length,
    findMany: () => saved,
    create: ({ data }) => {
      saved.push(data);
      return { id: String(saved.length) };
    },
  },
  task: empty,
  decision: empty,
  openQuestion: empty,
  $executeRawUnsafe: () => 1,
};
mock.module("@larity/db/client", () => ({
  prisma: {
    meeting: {
      findFirst: ({ where }) => {
        expect(where.runtime.sessionId).toBe(scope.sessionId);
        return {
          speakerMappings: { 1000: "contact" },
          client: { members: [{ id: "contact", name: "Host" }] },
        };
      },
    },
    meetingRuntime: {
      findFirstOrThrow: () => ({
        alertContract: "grouped-v1",
        manifest: ledger,
        meetingId: "m",
        meeting: { clientId: "client" },
      }),
    },
    $transaction: (fn) => fn(transaction),
  },
}));
mock.module("@larity/db/prisma", () => ({ Prisma: { DbNull: null } }));
mock.module("@larity/jobs/meeting-handoffs", () => ({
  SUMMARY_QUEUE: "summary",
}));
const { settleSealedMeeting } = await import(
  "../../../packages/meeting-mode/src/analysis/live/post-meeting"
);
mock.module("meeting-mode", () => ({
  settleSealedMeeting,
  unpackEmbeddingFromBase64: () => [],
}));
mock.module("../../../apps/workers/src/runtime/job-status", () => ({
  cleanupMeetingStateKeys: () => undefined,
  publishMeetingProcessed: () => undefined,
  setJobStatus: () => undefined,
}));
mock.module("../../../apps/workers/src/runtime/worker", () => ({
  BaseWorker: class {
    log = {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };
  },
}));
mock.module(
  "../../../apps/workers/src/jobs/summary/final-analysis-llm",
  () => ({ generateMeetingAnalysis: () => ({}) })
);
mock.module("../../../apps/workers/src/jobs/summary/embeddings", () => ({
  generateEmbedding: () => Promise.resolve([]),
  usableEmbedding: (vector) =>
    vector.length === 768 && vector.every(Number.isFinite),
}));
mock.module("../../../apps/workers/src/jobs/summary/extraction-llm", () => ({
  extractInsightsFromTranscriptChunk: () => {
    invoked++;
    const items = batch.map((x) => ({
      content: "Untrusted paraphrase",
      category: "COMMITMENT",
      speakerHint: x.speaker,
      transcriptEvidence: `[${x.speaker}]: ${x.text}`,
    }));
    return {
      decisions: [],
      tasks: [],
      openQuestions: [],
      importantPoints: [
        ...items,
        { ...items[1], content: "another paraphrase" },
      ],
    };
  },
}));
const { SummaryWorker } = await import(
  "../../../apps/workers/src/jobs/summary/summary.worker"
);
const extract = () =>
  new SummaryWorker().extract(meeting, batch, scope, scope.revision, () => []);
test("sealed path restores independent commitments, excludes private/incomplete sources and avoids duplicates", async () => {
  draft = null;
  saved = [];
  invoked = 0;
  await extract();
  expect(invoked).toBe(1);
  expect(draft.commitmentRecovery).toEqual({
    recovered: 2,
    duplicate: 2,
    unverified: 2,
  });
  expect(saved.map((p) => p.transcriptEvidence)).toEqual(["u0", "u1", "u4"]);
  expect(saved[2].speakerId).toBeNull();
  expect(saved[1].commitmentStatus).toBe("tentative");
  expect(saved[1].content).toBe(originals[1]);
  expect(JSON.stringify(draft)).not.toContain("private-review");
  expect(JSON.stringify(saved)).not.toContain("paraphrase");
  await extract();
  expect(saved.length).toBe(3);
  console.log(
    "OBSERVED unique commitments after summary retries",
    saved.length
  );
});
test("skip recovered draft additions when previous points may contain user changes", async () => {
  draft = null;
  saved = [{ content: "Edited", transcriptEvidence: "u1" }];
  invoked = 0;
  await extract();
  expect(saved.map((p) => p.transcriptEvidence)).toEqual(["u1", "u0"]);
  expect(saved[0].content).toBe("Edited");
  expect(draft.commitments).toHaveLength(3);
  console.log("OBSERVED preserved edits", saved.length);
});
test("a worker that loses the stage claim cannot write any points", async () => {
  draft = null;
  saved = [];
  owner = false;
  await extract();
  expect(saved).toEqual([]);
  owner = true;
  console.log("OBSERVED lost ownership writes", saved.length);
});
