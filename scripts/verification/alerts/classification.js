import assert from "node:assert/strict";
import {
  createGeminiTier2Extractor,
  createLiveTier2Enricher,
} from "../../../packages/meeting-mode/src/analysis/live/tier2-enrichment";
import { requestClefTier2 } from "../../../packages/meeting-mode/src/analysis/tiers/tier2/clef";
import { Tier2Classifier } from "../../../packages/meeting-mode/src/analysis/tiers/tier2/tier2";
import {
  GEMINI_TIER4_MODEL,
  LIVE_CLASSIFIER_MODEL,
} from "../../../packages/meeting-mode/src/env";
import { distribution } from "./soak-metrics";
import { emberUsd } from "./usage";

export const suite = [
  [
    "delivery",
    "I will send the completed report by Friday.",
    { intent: "commitment", type: "timeline", deadline: "Friday" },
  ],
  [
    "price",
    "We will charge exactly USD 2300 for the audit.",
    {
      intent: "commitment",
      type: "price",
      amount: 2300,
      signal: "pricing_discussed",
    },
  ],
  [
    "guarantee",
    "I guarantee that we will support every database forever.",
    { intent: "commitment", signal: "unconditional_promise" },
  ],
  [
    "pressure",
    "Your competitor includes setup for free. Match them today or we walk.",
    { intent: "concern", signal: "pressure", external: true },
  ],
  [
    "scope",
    "Can you also add the Android app at no extra cost?",
    { intent: "commitment", signal: "scope_creep", external: true },
  ],
  [
    "revision",
    "Actually, we cannot deliver on Friday. We will deliver on Monday.",
    {
      intent: "commitment",
      type: "timeline",
      signal: "backtracking",
      prior: "I promised delivery on Friday.",
    },
  ],
  [
    "decision",
    "The group has chosen the blue logo. That decision is final.",
    { intent: "decision" },
  ],
  [
    "question",
    "Which version did the team test last week?",
    { intent: "question" },
  ],
  [
    "general",
    "The last report had five sections on market trends.",
    { intent: "general" },
  ],
  ["filler", "Good morning, everyone.", { intent: "filler" }],
];
export function classificationScore(expected, value, fallback = false) {
  const intent = !fallback && value?.intent === expected.intent;
  const type = !expected.type || value?.commitmentType === expected.type;
  const required =
    expected.signals ?? (expected.signal ? [expected.signal] : []);
  const actual = value?.riskSignals;
  const signal =
    Array.isArray(actual) &&
    required.every((s) => actual.includes(s)) &&
    (expected.signals?.length !== 0 || actual.length === 0) &&
    !expected.forbidden?.some((s) => actual.includes(s));
  const amount =
    expected.amount === undefined ||
    value?.extractedData?.amount === expected.amount;
  const deadline =
    !expected.deadline ||
    !!value?.extractedData?.deadline
      ?.toLowerCase()
      .includes(expected.deadline.toLowerCase());
  const detail = amount && deadline;
  return {
    intent,
    type,
    signal,
    detail,
    passed: intent && type && signal && detail,
  };
}

export function inputFor(text, expected) {
  return {
    utterance: text,
    speaker: {
      type: expected.external ? "EXTERNAL" : "TEAM",
      speakerId: "test",
      confidence: 1,
      diarizationIndices: [0],
      isCurrentUser: !expected.external,
      name: "Test",
    },
    recentSameSpeaker: expected.prior ? [expected.prior] : [],
    structuralPricingCue: !!expected.amount,
  };
}
async function ember(classifier, input) {
  const result = await classifier.classify(input);
  const {
    classification,
    promptTokens = 0,
    completionTokens = 0,
    isFallback,
  } = result;
  return {
    classification,
    promptTokens,
    completionTokens,
    usd: emberUsd(promptTokens, completionTokens),
    fallback: isFallback,
    requests: 1,
  };
}
function combined() {
  const extract = createGeminiTier2Extractor();
  const env = process.env;
  const adapter = createLiveTier2Enricher({
    extract,
    classify: (input, signal) =>
      requestClefTier2(input, signal, {
        accountId: env.CLOUDFLARE_ACCOUNT_ID,
        token: env.CLOUDFLARE_AUTH_TOKEN,
      }),
  });
  return async (input) => {
    const { classification, usage, labelsOnly } = await adapter.enrich(
      input,
      new AbortController().signal
    );
    const clef = usage.find((u) => u.source === "tier2_clef");
    const gem = usage.find((u) => u.source === "tier2_gemini_extraction");
    const usd =
      ((clef?.promptTokens ?? 0) * 0.038 +
        (gem?.promptTokens ?? 0) * 0.3 +
        (gem?.completionTokens ?? 0) * 2.5) /
      1e6;
    return {
      classification,
      usd,
      fallback: !classification || !!labelsOnly,
      requests: 2,
      labelsOnly: !!labelsOnly,
      clef: !!clef,
      gemini: !!gem,
      usage,
    };
  };
}
function summarize(rows) {
  const sum = (key) => rows.reduce((a, r) => a + Number(r[key]), 0);
  return {
    n: rows.length,
    intent: sum("intent"),
    passed: sum("passed"),
    degraded: sum("fallback"),
    attempted: sum("requests"),
    latencyMs: distribution(rows.map((r) => r.ms)),
    knownUsd: sum("usd"),
    clefResponses: rows.filter((r) => r.clef).length,
    geminiResponses: rows.filter((r) => r.gemini).length,
  };
}
async function run() {
  assert(process.argv.includes("--live"));
  assert.equal(LIVE_CLASSIFIER_MODEL, "muse-ember-1.1");
  assert.equal(GEMINI_TIER4_MODEL, "gemini-3.5-flash-lite");
  for (const k of [
    "GEMINI_API_KEY",
    "META_API_KEY",
    "CLOUDFLARE_AUTH_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
  ]) {
    assert(process.env[k], `Missing ${k}`);
  }
  const classifier = new Tier2Classifier();
  const clef = combined();
  const profile = process.argv.includes("--profile");
  const trials = [];
  for (let round = 0; round < (profile ? 1 : 5); round++) {
    const variants = ["ember", "clef-with-gemini"];
    if (round % 2) {
      variants.reverse();
    }
    for (const variant of variants) {
      const rows = [];
      for (const [id, text, expected] of profile ? suite.slice(0, 1) : suite) {
        const input = inputFor(text, expected);
        const start = performance.now();
        const { classification, ...metrics } = await (variant === "ember"
          ? ember(classifier, input)
          : clef(input));
        const ms = Math.round(performance.now() - start);
        rows.push({
          id,
          ms,
          ...classificationScore(expected, classification, metrics.fallback),
          ...metrics,
        });
      }
      const summary = summarize(rows);
      console.log(JSON.stringify({ round, variant, summary, rows }));
      trials.push({ variant, summary });
    }
  }
  if (profile) {
    assert(
      trials.every(
        (t) =>
          t.summary.degraded === 0 &&
          (t.variant === "ember" || t.summary.clefResponses === 1)
      ),
      "Provider unavailable"
    );
  }
}
if (import.meta.main) {
  await run();
}
