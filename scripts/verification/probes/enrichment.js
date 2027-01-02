import { check } from "../check.js";

const { createLiveTier2Enricher } = await import(
  `${process.cwd()}/packages/meeting-mode/src/analysis/live/tier2-enrichment`
);
const enricher = createLiveTier2Enricher({
  extract: () => Promise.reject(new Error("Gemini unavailable")),
  classify: async () => ({
    labels: {
      intent: { value: "commitment", probability: 0.99 },
      commitmentType: { value: "timeline", probability: 0.99 },
      tone: { value: "confident", probability: 0.99 },
      riskProbabilities: { unconditional_promise: 0.99 },
    },
    promptTokens: 10,
    completionTokens: 0,
  }),
});
const result = await enricher.enrich(
  {
    utterance: "I guarantee delivery tomorrow",
    speaker: {
      speakerId: "x",
      type: "TEAM",
      confidence: 1,
      isCurrentUser: true,
      diarizationIndices: [0],
    },
    recentSameSpeaker: [],
  },
  new AbortController().signal
);
console.log(JSON.stringify(result));
check(
  "fallback",
  result.classification?.intent ?? null,
  "commitment",
  "commitment"
);
