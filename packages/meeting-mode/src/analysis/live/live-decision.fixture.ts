import type { Tier4Context } from "../types";

export function context(): Tier4Context {
  const speaker = {
    speakerId: "team",
    userId: "ada",
    name: "Ada",
    type: "TEAM" as const,
    confidence: 1,
    isCurrentUser: true,
    diarizationIndices: [0],
  };
  return {
    utterance: "We cannot deliver until June",
    triggerUtteranceId: "s:1",
    sessionId: "s",
    speaker,
    topicId: undefined,
    topicSummary: "Delivery",
    relevantConstraints: [],
    matchedCommitments: [],
    matchedHistoricalItems: [],
    tier1Result: {
      detections: [],
      blocklistHit: false,
      technicalHit: false,
      pricingHit: false,
    },
    tier2Classification: {
      intent: "general",
      commitmentType: null,
      tone: "neutral",
      riskSignals: [],
      extractedData: {},
      confidence: 0,
    },
    recentUtterances: [
      {
        utteranceId: "s:0",
        sessionId: "s",
        text: "We promise delivery in May",
        speaker,
        confidenceScore: 1,
        duration: 1,
        startOffset: 0,
        timestamp: 1,
        mergedCount: 1,
        wordCount: 6,
      },
    ],
  };
}
