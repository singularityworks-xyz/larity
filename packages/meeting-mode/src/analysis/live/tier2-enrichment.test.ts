import { beforeEach, expect, test } from "bun:test";
import { getMetricsSnapshot, resetMetrics } from "../metrics";
import type { ClefTier2Labels } from "../tiers/tier2/clef";
import type { Tier2Classification, Tier2Input } from "../types";
import { createLiveTier2Enricher } from "./tier2-enrichment";

const input: Tier2Input = {
  utterance: "I'm Grace. I'll migrate two systems by Friday for USD 4000.",
  recentSameSpeaker: [],
  structuralPricingCue: true,
  speaker: {
    speakerId: "1",
    name: "External speaker",
    type: "EXTERNAL",
    confidence: 1,
    diarizationIndices: [1],
    isCurrentUser: false,
  },
  knownClientMembers: [{ id: "client-1", name: "Grace" }],
};

const detailed: Tier2Classification = {
  intent: "commitment",
  commitmentType: "timeline",
  tone: "neutral",
  confidence: 0.9,
  riskSignals: ["vague_ownership", "backtracking"],
  extractedData: {
    deadline: "Friday",
    quantity: 2,
    scope: "migrate two systems",
    amount: 4000,
    currency: "USD",
  },
  topicDelta: { labelHint: "Migration", owner: "Grace", deadline: "Friday" },
  identityGuess: { index: "1", memberId: "client-1" },
};
const labels: ClefTier2Labels = {
  intent: { value: "question", probability: 0.97 },
  commitmentType: { value: null, probability: 0.96 },
  tone: { value: "confident", probability: 0.98 },
  riskProbabilities: {
    vague_ownership: 0.04,
    backtracking: 0.45,
    open_scope: 0.92,
    pricing_discussed: 0.08,
  },
};

const extraction = {
  classification: detailed,
  promptTokens: 200,
  completionTokens: 150,
};

beforeEach(resetMetrics);

test("uses confident Clef labels and keeps exact fields and the ledger intent on disagreement", async () => {
  const enricher = createLiveTier2Enricher({
    extract: async () => extraction,
    classify: async () => ({ labels, promptTokens: 300, completionTokens: 0 }),
  });
  const result = await enricher.enrich(input, new AbortController().signal);
  expect(result.classification).toEqual({
    ...detailed,
    tone: "confident",
    riskSignals: ["pricing_discussed", "backtracking", "open_scope"],
  });
  expect(result.usage).toMatchObject([
    {
      source: "tier2_gemini_extraction",
      promptTokens: 200,
      completionTokens: 150,
    },
    { source: "tier2_clef", promptTokens: 300, completionTokens: 0 },
  ]);
});

test("uses completed Gemini enrichment when Clef exceeds the shared deadline", async () => {
  const enricher = createLiveTier2Enricher({
    extract: async () => extraction,
    classify: () => new Promise(() => undefined),
    timeoutMs: 20,
  });
  const result = await enricher.enrich(input, new AbortController().signal);
  expect(result.classification?.topicDelta).toEqual(detailed.topicDelta);
  expect(result.classification?.tone).toBe(detailed.tone);
  expect(result.usage).toHaveLength(1);
  expect(
    getMetricsSnapshot().counters["pipeline.tier2_clef_timeouts_total"]
  ).toBe(1);
});

test("returns no state on invalid extraction and keeps available usage", async () => {
  const enricher = createLiveTier2Enricher({
    extract: async () => ({ ...extraction, classification: null }),
    classify: async () => ({ labels, promptTokens: 300, completionTokens: 0 }),
  });
  const result = await enricher.enrich(input, new AbortController().signal);
  expect(result.classification).toBeNull();
  expect(result.usage).toHaveLength(2);
  expect(
    getMetricsSnapshot().counters[
      "pipeline.tier2_gemini_extraction_schema_errors_total"
    ]
  ).toBe(1);
});

test("passes cancellation to both calls and drops late state", async () => {
  const session = new AbortController();
  const signals: AbortSignal[] = [];
  const enricher = createLiveTier2Enricher({
    extract: (_input, signal) => {
      signals.push(signal);
      return new Promise(() => undefined);
    },
    classify: (_input, signal) => {
      signals.push(signal);
      return new Promise(() => undefined);
    },
  });
  const result = enricher.enrich(input, session.signal);
  await Promise.resolve();
  session.abort();
  expect(signals).toHaveLength(2);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(await result).toEqual({ classification: null, usage: [] });
});

test("keeps reliable labels without inventing details when extraction is unavailable", async () => {
  const fallback = createLiveTier2Enricher({
    extract: () => Promise.reject(new Error("unavailable")),
    classify: async () => ({
      labels: {
        ...labels,
        intent: { value: "commitment", probability: 0.99 },
        commitmentType: { value: "price", probability: 0.97 },
        tone: { value: "confident", probability: 0.52 },
      },
      promptTokens: 100,
      completionTokens: 0,
    }),
  });
  const result = await fallback.enrich(input, new AbortController().signal);
  expect(result.classification).toEqual({
    intent: "commitment",
    commitmentType: "price",
    tone: "neutral",
    confidence: 0.99,
    extractedData: {},
    riskSignals: ["pricing_discussed", "open_scope"],
  });
  expect(result.usage).toHaveLength(1);
});

test("does not treat uncertain labels as a commitment after extraction fails", async () => {
  const fallback = createLiveTier2Enricher({
    extract: () => Promise.reject(new Error("unavailable")),
    classify: async () => ({
      labels: { ...labels, intent: { value: "commitment", probability: 0.52 } },
      promptTokens: 100,
      completionTokens: 0,
    }),
  });
  const result = await fallback.enrich(input, new AbortController().signal);
  expect(result.classification).toBeNull();
});
