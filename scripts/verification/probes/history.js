import { mock } from "bun:test";
import { resolveSync as bunResolveSync, sleep as bunSleep } from "bun";
import { check } from "../check.js";

mock.module(bunResolveSync("@larity/db/redis", process.cwd()), () => ({
  publishSystemEvent: () => Promise.resolve(),
}));
const { MeetingPipelineEngine } = await import(
  `${process.cwd()}/packages/meeting-mode/src/analysis/engine`
);
const { UtteranceFinalizer } = await import(
  `${process.cwd()}/packages/meeting-mode/src/transcript/utterances/finalizer`
);
const { Tier2Classifier } = await import(
  `${process.cwd()}/packages/meeting-mode/src/analysis/tiers/tier2/tier2`
);
const { Tier4DeepReasoner } = await import(
  `${process.cwd()}/packages/meeting-mode/src/analysis/tiers/tier4/tier4`
);
const calls = [],
  writes = [],
  prompts = [],
  history = [];
const f = new UtteranceFinalizer(
  { hset: async () => 1, publish: async () => 1 },
  {
    mergerPublishGapMs: 5000,
    dependencies: {
      embedder: {
        embed: async (s) => (s.includes("Friday") ? [1, 0] : [0, 1]),
      },
      topicManager: {
        assignTopic: async (u) => {
          u.embedding = await u.embeddingPromise;
          return "t";
        },
        closeSession: () => Promise.resolve(),
        getTopics: () => [],
        applyTier2TopicDelta: () => Promise.resolve(),
      },
    },
  }
);
const engine = new MeetingPipelineEngine({
  offlineLegacyMode: true,
  finalizer: f,
  constraintManager: {
    ensureHydrated: () => Promise.resolve(),
    getAll: () => [],
    processUtterance: async () => null,
  },
  commitmentManager: {
    addCommitment: async (_s, c) => writes.push(c.statement),
    getAll: () => [],
    hydrateSession: async () => null,
    search: () => [],
  },
  getContextPayload: async () => null,
  tier2: new Tier2Classifier({
    invoke: (input) => {
      calls.push(input.utterance);
      return {
        text: JSON.stringify({
          intent: "commitment",
          commitmentType: "timeline",
          tone: "neutral",
          riskSignals: [],
          confidence: 1,
          extractedData: {
            deadline: input.utterance.includes("Tuesday")
              ? "Tuesday"
              : "Friday",
          },
        }),
        promptTokens: 1,
        completionTokens: 1,
      };
    },
  }),
  tier4: new Tier4DeepReasoner({
    invoke: (prompt) => {
      prompts.push(prompt);
      return JSON.stringify({
        alertType: "none",
        routing: "shared",
        message: "safe",
        reasoning: "safe",
        confidence: 1,
        severity: "low",
        shouldSurface: false,
      });
    },
  }),
});
const t = Date.now() - 2200;
const row = (idx, s, i) => ({
  sessionId: "session",
  isFinal: true,
  type: "stt_final",
  channel: 0,
  diarizationIndex: idx,
  confidence: 1,
  duration: 0.9,
  speechTimestamp: t + i * 1000,
  start: i,
  ts: Date.now(),
  transcript: s,
});
const first = "We can ship on Friday.";
const second = "Actually we need Monday.";
f.onUtterancePublished((u) => {
  history.push(u);
});
await f.process(row(0, first, 0));
await f.process(row(1, second, 1));
await bunSleep(5);
await engine.evaluateUtterance(history[0]);
console.log(
  "earlier decision prompt contains later turn:",
  prompts[0].includes(second)
);
const r = await engine.evaluateUtterance({
  ...history[0],
  utteranceId: "session:2",
  text: "We can ship on Tuesday.",
  embedding: [0.99, 0.01],
});
console.log({
  injectedSimilarVectors: true,
  current: "Tuesday",
  cached: r.tier2CacheHit,
  deadline: r.tier2?.extractedData.deadline,
  calls,
  writes,
});
await f.closeSession("session");
engine.closeAll();
check("future", prompts[0].includes(second), false, false);
check("date", r.tier2?.extractedData.deadline, "Tuesday", "Tuesday");
