import { mock } from "bun:test";
import { resolveSync as bunResolveSync } from "bun";
import { check } from "../check.js";

mock.module(bunResolveSync("@larity/db/redis", process.cwd()), () => ({
  publishSystemEvent: () => Promise.resolve(),
}));
const { MeetingPipelineEngine } = await import(
  `${process.cwd()}/packages/meeting-mode/src/analysis/engine`
);
const { LiveDecisionAnalyzer } = await import(
  `${process.cwd()}/packages/meeting-mode/src/analysis/live/live-decision`
);
const { AlertPublisher } = await import(
  `${process.cwd()}/packages/meeting-mode/src/alerts/publisher`
);
const { CostManager } = await import(
  `${process.cwd()}/packages/meeting-mode/src/cost/manager`
);
const { getMetricsSnapshot } = await import(
  `${process.cwd()}/packages/meeting-mode/src/analysis/metrics`
);
const speaker = {
  speakerId: "s",
  name: "Sam",
  type: "TEAM",
  userId: "u",
  isCurrentUser: true,
  confidence: 1,
  diarizationIndices: [0],
};
const turn = (i, text) => ({
  text,
  speaker,
  sessionId: "s",
  utteranceId: `u${i}`,
  wordCount: text.split(" ").length,
  startOffset: i,
  duration: 1,
  mergedCount: 1,
  embedding: [1, 0],
  timestamp: Date.now() + 1000 * i,
  confidenceScore: 1,
});
const decision = {
  alertType: "risky_commitment",
  confidence: 1,
  severity: "high",
  evidenceId: "current",
};
let decisionCalls = 0,
  failedPublishes = 0;
const publisher = new AlertPublisher({
  redis: {
    publish: () => {
      failedPublishes++;
      throw new Error("synthetic broker failure");
    },
  },
  sessionId: "s",
});
const engine = new MeetingPipelineEngine({
  finalizer: {
    getRecentUtterancesChronological: () => [],
    getRecentEmbeddings: () => [],
    getRecentSameSpeakerText: () => [],
    applyTier2TopicDelta: () => Promise.resolve(),
  },
  costManager: new CostManager(),
  getContextPayload: async () => null,
  constraintManager: {
    ensureHydrated: () => Promise.resolve(),
    getAll: () => [],
    processUtterance: async () => null,
  },
  commitmentManager: {
    addCommitment: () => Promise.resolve(),
    getAll: () => [],
    hydrateSession: async () => null,
    search: () => [],
  },
  tier4Alerts: { publish: async (_, alert) => publisher.publish(alert) },
  liveAnalyzer: new LiveDecisionAnalyzer({
    invoke: () => {
      decisionCalls++;
      return {
        text: JSON.stringify(
          decisionCalls === 1
            ? decision
            : { ...decision, alertType: "none", evidenceId: null }
        ),
        promptTokens: 10,
        completionTokens: 5,
      };
    },
  }),
});
const results = [];
for (const [i, t] of [
  "I guarantee delivery tomorrow.",
  "Can everyone see the slides?",
  "Please introduce the new colleague.",
  "Okay.",
].entries()) {
  results.push(
    await engine.evaluateUtterance(turn(i, t), { queuedAtMs: Date.now() })
  );
}
console.log({
  decisionCalls,
  dropped: results.map((r) => r.dropped),
  surfaced: results[0].tier4Outcome.surfaced,
  failedPublishes,
  latencySamples:
    getMetricsSnapshot().histograms["pipeline.utterance_to_alert_ms"]?.count,
});
engine.closeAll();
check(
  "delivery",
  [failedPublishes, results[0].tier4Outcome.surfaced],
  [1, false],
  [1, false]
);
