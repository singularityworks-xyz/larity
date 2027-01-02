import { publishSystemEvent } from "@larity/db/redis";
import OpenAI from "openai";
import type { ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions";
import type { ReasoningEffort } from "openai/resources/shared";
import {
  EMBER_ENABLED,
  GENERALCOMPUTE_API_KEY,
  GENERALCOMPUTE_BASE_URL,
  GENERALCOMPUTE_TIER2_TIMEOUT_MS,
  LIVE_CLASSIFIER_MODEL,
  META_API_KEY,
  META_BASE_URL,
  TIER2_REASONING_EFFORT,
} from "../../../env";
import { createMeetingModeLogger } from "../../../logger";
import { incrementCounter } from "../../metrics";
import { classifierOutputLimit } from "../../output-limits";
import type {
  Tier2Classification,
  Tier2Input,
  Tier2Outcome,
} from "../../types";
import { tier2ClassificationSchema } from "../../types";

const log = createMeetingModeLogger("tier2-classifier");

const provider = EMBER_ENABLED ? "meta" : "generalcompute";
const schemaErrorCode = EMBER_ENABLED
  ? "META_SCHEMA_ERROR"
  : "GENERALCOMPUTE_SCHEMA_ERROR";
const providerErrorCode = EMBER_ENABLED ? "META_ERROR" : "GENERALCOMPUTE_ERROR";

export interface Tier2InvokeResult {
  completionTokens: number;
  promptTokens: number;
  text: string;
}

type Tier2ChatRequest = ChatCompletionCreateParamsNonStreaming;

function reasoningEffort(): ReasoningEffort {
  const raw = TIER2_REASONING_EFFORT;
  if (
    raw === "none" ||
    raw === "minimal" ||
    raw === "low" ||
    raw === "medium" ||
    raw === "high" ||
    raw === "xhigh"
  ) {
    return raw;
  }
  return "low";
}

function providerFailure(error: unknown): NonNullable<Tier2Outcome["failure"]> {
  if (
    error instanceof OpenAI.APIConnectionTimeoutError ||
    (error instanceof Error && error.name === "TimeoutError")
  ) {
    return "timeout";
  }
  if (error instanceof Error && "status" in error && error.status === 429) {
    return "rate_limited";
  }
  return "provider_error";
}

export interface Tier2ClassifierOptions {
  invoke?: (
    input: Tier2Input,
    timeoutMs: number,
    signal?: AbortSignal
  ) => Promise<Tier2InvokeResult>;
  publishWarning?: typeof publishSystemEvent;
  timeoutMs?: number;
}

export class Tier2Classifier {
  private readonly publishWarning: typeof publishSystemEvent;
  private readonly openai: OpenAI | undefined;
  private readonly timeoutMs: number;
  private readonly invoke: NonNullable<Tier2ClassifierOptions["invoke"]>;

  constructor(options: Tier2ClassifierOptions = {}) {
    this.publishWarning = options.publishWarning ?? publishSystemEvent;
    this.timeoutMs = options.timeoutMs ?? GENERALCOMPUTE_TIER2_TIMEOUT_MS;
    if (options.invoke) {
      this.openai = undefined;
      this.invoke = options.invoke;
    } else if (EMBER_ENABLED ? META_API_KEY : GENERALCOMPUTE_API_KEY) {
      this.openai = new OpenAI({
        apiKey: EMBER_ENABLED ? META_API_KEY : GENERALCOMPUTE_API_KEY,
        baseURL: EMBER_ENABLED ? META_BASE_URL : GENERALCOMPUTE_BASE_URL,
        maxRetries: 0,
      });
      this.invoke = (input, timeoutMs, signal) =>
        this.invokeTier2(input, timeoutMs, signal);
    } else {
      this.openai = undefined;
      this.invoke = async () => ({
        completionTokens: 0,
        promptTokens: 0,
        text: JSON.stringify({
          action: "none",
          confidence: 0,
          reasoning: "GENERALCOMPUTE_API_KEY not set",
        }),
      });
    }
  }

  private async invokeBounded(
    input: Tier2Input,
    timeoutMs: number,
    session: AbortSignal
  ) {
    session.throwIfAborted();
    const deadline = new AbortController();
    const signal = AbortSignal.any([session, deadline.signal]);
    const timer = setTimeout(
      () =>
        deadline.abort(
          new DOMException("Classification deadline", "TimeoutError")
        ),
      timeoutMs
    );
    const aborted = Promise.withResolvers<never>();
    const cancel = () => aborted.reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await Promise.race([
        aborted.promise,
        Promise.resolve().then(() => {
          signal.throwIfAborted();
          return this.invoke(input, timeoutMs, signal);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  }

  async classify(
    input: Tier2Input,
    sessionId?: string,
    budget?: { signal: AbortSignal; timeoutMs: number }
  ): Promise<Tier2Outcome> {
    try {
      const { text, promptTokens, completionTokens } = budget
        ? await this.invokeBounded(input, budget.timeoutMs, budget.signal)
        : await this.invoke(input, this.timeoutMs);
      const parsed = parseTier2Response(text);
      const validation = tier2ClassificationSchema.safeParse(parsed);
      if (!validation.success) {
        log.warn("Tier2 returned an invalid response");
        if (sessionId) {
          this.publishWarning(sessionId, {
            source: provider,
            severity: "warning",
            code: schemaErrorCode,
            message:
              "Fast classification returned an invalid response schema. Fallback rules applied.",
          }).catch(() => undefined);
        }
        return {
          classification: fallbackClassification(),
          failure: "invalid_response",
          isFallback: true,
          shouldStopForDeepReasoning: true,
          promptTokens: promptTokens || 0,
          completionTokens: completionTokens || 0,
        };
      }

      const classification = validation.data;
      return {
        classification,
        isFallback: false,
        shouldStopForDeepReasoning: shouldStopAtTier2(classification),
        promptTokens: promptTokens || 0,
        completionTokens: completionTokens || 0,
      };
    } catch (error) {
      budget?.signal.throwIfAborted();
      const failure = providerFailure(error);
      log.warn({ failure }, "Tier2 classification unavailable");
      if (failure === "timeout") {
        incrementCounter("pipeline.tier2_timeouts_total");
      }
      if (sessionId) {
        this.publishWarning(sessionId, {
          source: provider,
          severity: "warning",
          code: providerErrorCode,
          message:
            "Fast classification engine is offline or timed out. Fallback rules applied.",
        }).catch(() => undefined);
      }
      return {
        classification: fallbackClassification(),
        failure,
        // See above: an unreachable classifier must not widen Tier 4.
        isFallback: true,
        shouldStopForDeepReasoning: true,
        promptTokens: 0,
        completionTokens: 0,
      };
    }
  }

  private async invokeTier2(
    input: Tier2Input,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<Tier2InvokeResult> {
    if (!this.openai) {
      throw new Error("Tier2 client not initialized");
    }

    const request = buildTier2Request(input);
    const completion = await this.openai.chat.completions.create(request, {
      timeout: timeoutMs,
      signal,
    });

    // A response can still carry billable usage when its content is empty.
    return {
      text: completion.choices[0]?.message?.content ?? "",
      promptTokens: completion.usage?.prompt_tokens ?? 0,
      completionTokens: completion.usage?.completion_tokens ?? 0,
    };
  }
}

/**
 * Build the exact Tier 2 chat request (pure; no client needed).
 *
 * Exported so tests can lock the provider contract — model, `reasoning_effort`,
 * and strict `json_schema` — without mocking the SDK. Reconnection is a client
 * option (`maxRetries: 0`), not part of this body.
 */
export function buildTier2Request(input: Tier2Input): Tier2ChatRequest {
  return {
    model: LIVE_CLASSIFIER_MODEL,
    messages: [
      { role: "system", content: TIER2_CLASSIFICATION_PROMPT },
      { role: "user", content: buildTier2UserMessage(input) },
    ],
    temperature: 0,
    max_tokens: classifierOutputLimit,
    reasoning_effort: reasoningEffort(),
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "Tier2Classification",
        strict: true,
        schema: getTier2JsonSchema(),
      },
    },
  };
}

export const TIER2_CLASSIFICATION_PROMPT = [
  `You are Tier 2: fast semantic classifier for live multilingual business meetings.
Output must match the JSON schema only. All eight top-level keys are required (intent, commitmentType, tone, riskSignals, extractedData, confidence, topicDelta, identityGuess); all five extractedData keys are required (null when unused); topicDelta is null or a full object with all seven keys.

Classify the CURRENT utterance; use recentSameSpeaker only as short local context.

## Intent rubric — pick the FIRST that fits:

**commitment**: Any statement that creates, implies, requests, or revises a future obligation — delivery, price, timeline, scope, capability, or resource allocation.
- Affirmative: "I'll do X", "we can handle Z", "I promise", "guaranteed", "consider it done", "we'll deliver by Y", "within same budget", "no extra cost", "we'll integrate with any tool"
- Price/scope commitments: "I'll approve 30% discount", "we can build the mobile app within this budget", "99.99% uptime from day one"
- **Negative revisions of existing commitments**: "we can't make March 15th", "that timeline won't work", "we need to push delivery", "actually the price needs to be higher" — if the speaker is revising a prior promise, it is always commitment
- **Client requests that expand scope**: "can you also add X", "I assumed Y was included", "we'll need Z included" — these are commitment requests, classify as commitment with scope_creep risk signal

**decision**: A choice already resolved and agreed by the group that does NOT bind future action ("we're going with React", "that's finalized", "we decided to drop feature X").

**question**: Asks for info, approval, confirmation, or a decision.
- Does NOT include rhetorical questions that imply an unmet expectation ("I assumed X was included, right?" — this is concern/scope_creep, not question)
- Does NOT include pressure tactics disguised as questions ("your competitor already does this for free, why are you charging?" — this is concern with pressure)

**concern**: Expresses risk, objection, uncertainty, hesitation, legal/commercial worry, OR dissatisfaction with a proposal.
- Includes external pressure statements: "our CEO is watching", "your competitor offers this for free", "we'll have to go with another vendor"
- Includes downside of proposals: "that doesn't work for us", "we have a problem with X", "I'm not comfortable with that timeline"
- Includes scope creep from clients: "I assumed the data migration was included, right?" — this implies unconfirmed scope expansion

**filler**: Greeting, backchannel ("yeah", "okay", "mm-hmm", "right"), audibility check, polite closer, noise. Also includes simple acknowledgments with no substantive content.

**general**: Substantive but none of the above — analysis, context, explanation, procedural discussion with no binding, decision, or concern.
- EXCEPTION: If the utterance discusses unreleased strategy, M&A, confidential info, or internal financials that should not be shared externally, classify as general BUT include riskSignals: ["disclosure"].

## commitmentType — set when intent is commitment or decision (else null):
- timeline: binds a deadline or delivery date
- price: mentions a specific amount, currency, or pricing decision
- scope: defines what is or is not included (including negative scope: "we can't include X")
- resource: assigns people or capacity
- capability: claims ability to do something ("we can handle X", "we support Y", "our system does Z")

## Tone — describe the speaker's emotional register, not the content:
- neutral: Default conversational tone, factual delivery, no emotional charge
- confident: Assertive and self-assured, positive framing, no hedging. NOT aggressive.
- hesitant: Uncertainty, hedging ("maybe", "I think", "possibly", "sort of"), pauses, self-correction
- defensive: Deflecting blame, justifying, explaining repeatedly, "I told you already", passive-aggressive or dismissive responses to challenges
- aggressive: Sharp or hostile language, interrupting, condescending ("that's just not how X works"), personal criticism, raised intensity
- Do NOT mark confident speech about positive outcomes as aggressive. Do NOT mark factual delivery as defensive.

## Risk signals (max 3; choose only the most business-critical for the utterance):
- unconditional_promise: Absolute guarantees without qualifiers ("100%", "guarantee", "no problem at all", "always", "never fail"). NOT confident language — only over-promising.
- underestimation: Dismissing complexity ("straightforward", "easy", "no problem", "shouldn't take long", "simple"). Explicitly under-values time/effort.
- open_scope: High-ambiguity work items with no boundaries ("full integration", "entire app", "any tool", "complete rebuild", "whatever you need"). Implies unverified scope.
- vague_deadline: Missing or extremely fuzzy timeframes ("soon", "ASAP", "at some point", "later", "eventually"). Also when a deadline-critical task has no timeline assigned.
- vague_ownership: No person or team accountable ("someone should", "they'll handle it", "it'll get done", "we need to sort out"). Passive ownership with no responsible party.
- scope_creep: Expanding deliverables beyond the current agreement mid-conversation ("also add X", "I assumed Y was included", "while you're at it", "can you also"). Client casually adding features or rewriting scope.
- pressure: Urgency tactics or leverage ("CEO needs this", "deadline from above", "your competitor offers this", "we'll go elsewhere", "need answer today"). Social proof, authority pressure, ultimatums.
- timeline_risk: Timeline that contradicts known constraints or seems impossible under current scope. Overlaps with backtracking but specifically about time contradictions.
- backtracking: Reversing or walking back a previous statement ("actually we need", "I know we said X but", "that was never confirmed", "we didn't agree to that"). Denying or revising prior commitments.
- disclosure: Promising to share, expose, or give access to data that may be confidential (client data, internal figures, PII, passwords, API keys, unreleased plans, M&A strategy). "I can share X", "I'll send you Y", "let me give you access".
- compliance: Regulatory or legal noncompliance risk (GDPR, HIPAA, data storage, privacy, data residency). Mentions of storing PII unsafely or mishandling sensitive data.
- manipulation: Emotional manipulation or psychological leverage — guilt-tripping ("after everything we've done for you"), playing victim ("you'll put us out of business with these rates"), false urgency ("my job depends on this", "I'll be fired if"), flattery-as-leverage ("you're the best, that's why we need you to"), or manufactured emotional stakes ("our entire quarter rides on this"). Different from pressure (explicit deadlines/ultimatums from authority) — manipulation uses guilt, obligation, or emotional debt.
- escalation: Rapid raising of stakes (involving executives, legal, or external parties suddenly; threatening to escalate disputes).
- pricing_discussed: Any specific price, amount, currency, discount, or rate mentioned — even as a hypothetical. This is a factual marker, always include it when money is mentioned.

## Other rules:
- Always include "pricing_discussed" when any specific price/amount/currency/discount/rate appears — never omit it.
- Skip riskSignals for pure filler or STT noise.
- extractedData: fill only from explicit speech; never infer. Use null for any key not present.
- topicDelta: null unless the utterance carries a clear topic signal; if set, include all seven keys (unused ones null).
- identityGuess: always null. Names are resolved locally.
- English, Hindi, Hinglish, code-switching. Broken STT → lower confidence; never invent facts.

## Examples:
{"intent":"commitment","commitmentType":"timeline","tone":"confident","riskSignals":["vague_deadline"],"extractedData":{"deadline":"end of this month","quantity":null,"scope":"integration","amount":null,"currency":null},"confidence":0.9,"topicDelta":null}
{"intent":"commitment","commitmentType":"price","tone":"confident","riskSignals":["pricing_discussed"],"extractedData":{"deadline":null,"quantity":null,"scope":null,"amount":2500,"currency":"USD"},"confidence":0.9,"topicDelta":null}
{"intent":"filler","commitmentType":null,"tone":"neutral","riskSignals":[],"extractedData":{"deadline":null,"quantity":null,"scope":null,"amount":null,"currency":null},"confidence":0.95,"topicDelta":null}
{"intent":"concern","commitmentType":null,"tone":"hesitant","riskSignals":["scope_creep","pressure"],"extractedData":{"deadline":null,"quantity":null,"scope":null,"amount":null,"currency":null},"confidence":0.85,"topicDelta":null}
{"intent":"concern","commitmentType":null,"tone":"hesitant","riskSignals":["manipulation","pricing_discussed"],"extractedData":{"deadline":null,"quantity":null,"scope":null,"amount":null,"currency":null},"confidence":0.8,"topicDelta":null}`,
].join("\n");

export function buildTier2UserMessage(input: Tier2Input): string {
  const recentBlock = input.recentSameSpeaker.length
    ? input.recentSameSpeaker
        .map((utterance, index) => `${index + 1}. ${utterance}`)
        .join("\n")
    : "None";

  const speakerInfo = {
    type: input.speaker.type,
    isCurrentUser: input.speaker.isCurrentUser,
  };

  return [
    `utterance: ${input.utterance}`,
    `speaker: ${JSON.stringify(speakerInfo)}`,
    `recentSameSpeaker:\n${recentBlock}`,
    `topicLabel: ${input.topicLabel ?? "unknown"}`,
    input.structuralPricingCue ? "pricingCue: true" : "pricingCue: false",
    "Return only JSON.",
  ]
    .filter(Boolean)
    .join("\n\n");
}
function fallbackClassification(): Tier2Classification {
  return {
    intent: "general",
    commitmentType: null,
    tone: "neutral",
    riskSignals: [],
    extractedData: {},
    confidence: 0,
    identityGuess: undefined,
  };
}

function shouldStopAtTier2(classification: Tier2Classification): boolean {
  const lowSignalIntent =
    classification.intent === "filler" || classification.intent === "general";

  return (
    lowSignalIntent &&
    classification.riskSignals.length === 0 &&
    classification.confidence > 0.8
  );
}

function parseTier2Response(raw: string): unknown {
  let trimmed = raw.trim();
  if (!trimmed) {
    return;
  }

  if (trimmed.startsWith("```json")) {
    trimmed = trimmed.slice(7);
  } else if (trimmed.startsWith("```")) {
    trimmed = trimmed.slice(3);
  }
  if (trimmed.endsWith("```")) {
    trimmed = trimmed.slice(0, trimmed.length - 3);
  }
  trimmed = trimmed.trim();

  try {
    return JSON.parse(trimmed);
  } catch {
    return;
  }
}

function nullableString(): { anyOf: [{ type: "string" }, { type: "null" }] } {
  return { anyOf: [{ type: "string" }, { type: "null" }] };
}

function nullableNumber(): { anyOf: [{ type: "number" }, { type: "null" }] } {
  return { anyOf: [{ type: "number" }, { type: "null" }] };
}

export function getTier2JsonSchema(): Record<string, unknown> {
  const topicDeltaObject = {
    type: "object",
    additionalProperties: false,
    properties: {
      labelHint: nullableString(),
      decision: nullableString(),
      commitment: nullableString(),
      openQuestion: nullableString(),
      risk: nullableString(),
      owner: nullableString(),
      deadline: nullableString(),
    },
    required: [
      "labelHint",
      "decision",
      "commitment",
      "openQuestion",
      "risk",
      "owner",
      "deadline",
    ],
  };

  return {
    type: "object",
    additionalProperties: false,
    properties: {
      intent: {
        type: "string",
        enum: [
          "commitment",
          "decision",
          "question",
          "concern",
          "filler",
          "general",
        ],
      },
      commitmentType: {
        anyOf: [
          { type: "null" },
          {
            type: "string",
            enum: ["timeline", "scope", "resource", "price", "capability"],
          },
        ],
      },
      tone: {
        type: "string",
        enum: ["neutral", "defensive", "aggressive", "hesitant", "confident"],
      },
      riskSignals: {
        type: "array",
        items: { type: "string" },
      },
      extractedData: {
        type: "object",
        additionalProperties: false,
        properties: {
          deadline: nullableString(),
          quantity: nullableNumber(),
          scope: nullableString(),
          amount: nullableNumber(),
          currency: nullableString(),
        },
        required: ["deadline", "quantity", "scope", "amount", "currency"],
      },
      confidence: { type: "number" },
      topicDelta: {
        anyOf: [{ type: "null" }, topicDeltaObject],
      },
      identityGuess: {
        anyOf: [
          { type: "null" },
          {
            type: "object",
            additionalProperties: false,
            properties: {
              index: { type: "string" },
              memberId: { type: "string" },
            },
            required: ["index", "memberId"],
          },
        ],
      },
    },
    required: [
      "intent",
      "commitmentType",
      "tone",
      "riskSignals",
      "extractedData",
      "confidence",
      "topicDelta",
      "identityGuess",
    ],
  };
}
