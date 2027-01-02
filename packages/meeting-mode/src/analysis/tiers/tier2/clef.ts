import { z } from "zod";
import type { Tier2Classification, Tier2Input } from "../../types";
import {
  tier2CommitmentTypeSchema,
  tier2IntentSchema,
  tier2ToneSchema,
} from "../../types";

interface ClefLabel<Value> {
  probability: number;
  value: Value;
}

export interface ClefTier2Labels {
  commitmentType: ClefLabel<Tier2Classification["commitmentType"]>;
  intent: ClefLabel<Tier2Classification["intent"]>;
  riskProbabilities: Readonly<Record<string, number>>;
  tone: ClefLabel<Tier2Classification["tone"]>;
}

const MODEL = "clef-flash";

const intentCriteria = {
  commitment: "Creates, requests, or revises a future obligation",
  decision: "States a settled group choice without a future obligation",
  question: "Asks for information, approval, or confirmation",
  concern: "Expresses a risk, objection, uncertainty, or dissatisfaction",
  filler: "Greeting, brief acknowledgment, backchannel, or speech noise",
  general: "Substantive explanation, background, or procedural discussion",
} satisfies Record<Tier2Classification["intent"], string>;

const commitmentCriteria = {
  none: "No commitment type applies",
  timeline: "Deadline or delivery date",
  scope: "Work or deliverables included or excluded",
  resource: "People or capacity assigned",
  price: "Specific amount, currency, or pricing decision",
  capability: "Stated ability to do or support something",
} satisfies Record<
  "none" | NonNullable<Tier2Classification["commitmentType"]>,
  string
>;

const toneCriteria = {
  neutral: "Conversational or factual delivery",
  defensive: "Deflects blame, justifies an action, or dismisses a challenge",
  aggressive: "Hostile, condescending, or personally critical language",
  hesitant: "Uncertain, hedged, or self-correcting language",
  confident: "Assertive and self-assured language",
} satisfies Record<Tier2Classification["tone"], string>;

const riskDescriptions = {
  unconditional_promise: "an absolute guarantee without qualifications",
  underestimation:
    "explicitly dismissing the time, effort, or complexity involved",
  open_scope: "an unbounded or highly ambiguous deliverable",
  vague_deadline: "a fuzzy or missing deadline for time-sensitive work",
  vague_ownership: "a task without an accountable person or team",
  scope_creep: "a request or assumption that expands agreed deliverables",
  pressure: "urgency tactics, authority, competitor leverage, or an ultimatum",
  timeline_risk:
    "a timeline that conflicts with known constraints or seems infeasible",
  backtracking:
    "a denial, reversal, or revision of a prior statement or commitment",
  disclosure:
    "an offer or promise to reveal potentially confidential information",
  compliance:
    "a legal or regulatory risk such as unsafe handling of personal data",
  manipulation:
    "emotional leverage through guilt, obligation, or manufactured stakes",
  escalation:
    "a threat or sudden move to involve executives, legal, or outside parties",
  pricing_discussed:
    "a specific price, monetary amount, currency, discount, or rate, including hypotheticals",
};

const questions = {
  intent: {
    type: "choice",
    instructions:
      "Classify the primary intent of the current multilingual business meeting utterance. Prioritize future obligations, including requests to add work and revisions to prior commitments.",
    criteria: intentCriteria,
  },
  commitment_type: {
    type: "choice",
    instructions:
      "Classify the type of commitment stated, requested, revised, or decided in the current utterance. Use none when no type applies.",
    criteria: commitmentCriteria,
  },
  tone: {
    type: "choice",
    instructions: "Classify the tone expressed in the current utterance.",
    criteria: toneCriteria,
  },
  ...Object.fromEntries(
    Object.entries(riskDescriptions).map(([id, description]) => [
      id,
      {
        type: "noul",
        instructions: `Does the current utterance show ${description}? Use prior utterances only as context and preserve negation.`,
      },
    ])
  ),
};

const probabilitySchema = z.number().min(0).max(1);

function choiceAnswerSchema<Value extends string>(value: z.ZodType<Value>) {
  return z
    .object({
      type: z.literal("choice"),
      choice: value,
      probabilities: z.record(z.string(), probabilitySchema),
    })
    .transform(({ choice, probabilities }, context) => {
      const probability = probabilities[choice];
      if (probability === undefined) {
        context.addIssue({
          code: "custom",
          message: "Missing probability for the winning choice",
        });
        return z.NEVER;
      }
      return { value: choice, probability };
    });
}

const choiceAnswersSchema = z
  .object({
    intent: choiceAnswerSchema(tier2IntentSchema),
    commitment_type: choiceAnswerSchema(
      z.union([tier2CommitmentTypeSchema, z.literal("none")])
    ),
    tone: choiceAnswerSchema(tier2ToneSchema),
  })
  .transform(({ intent, commitment_type: commitment, tone }) => ({
    intent,
    commitmentType: {
      value: commitment.value === "none" ? null : commitment.value,
      probability: commitment.probability,
    },
    tone,
  }));

const riskAnswerSchema = z
  .object({ type: z.literal("noul"), noul: probabilitySchema })
  .transform(({ noul }) => noul);

const riskAnswersSchema = z
  .object(
    Object.fromEntries(
      Object.keys(riskDescriptions).map((id) => [id, riskAnswerSchema])
    )
  )
  .transform((riskProbabilities) => ({ riskProbabilities }));

const responseSchema = z.object({
  success: z.literal(true),
  result: z.object({
    answers: z.intersection(choiceAnswersSchema, riskAnswersSchema),
    usage: z.object({
      input_tokens: z.int().nonnegative(),
      output_tokens: z.int().nonnegative(),
    }),
  }),
});

export async function requestClefTier2(
  input: Tier2Input,
  signal: AbortSignal,
  {
    accountId,
    token,
    request = fetch,
  }: {
    accountId: string;
    request?: typeof fetch;
    token: string;
  }
): Promise<{
  completionTokens: number;
  labels: ClefTier2Labels;
  promptTokens: number;
}> {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/@cf/cloudflare/${MODEL}`;
  let response: Response;
  let payload: unknown;
  try {
    signal.throwIfAborted();
    response = await request(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      redirect: "error",
      signal,
      body: JSON.stringify({
        model: MODEL,
        state: {
          utterance: input.utterance,
          recentSameSpeaker: input.recentSameSpeaker,
          speakerType: input.speaker.type,
          topicLabel: input.topicLabel,
          structuralPricingCue: input.structuralPricingCue,
        },
        questions,
      }),
    });
    if (response.ok) {
      payload = await response.json().catch(() => undefined);
    }
    signal.throwIfAborted();
  } catch {
    if (signal.aborted) {
      throw new DOMException("Clef Tier 2 request aborted", "AbortError");
    }
    throw new Error("Clef Tier 2 request failed");
  }

  if (!response.ok) {
    throw new Error(`Clef Tier 2 returned HTTP ${response.status}`);
  }

  const parsed = responseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error("Clef Tier 2 returned an invalid response");
  }

  const { answers, usage } = parsed.data.result;
  return {
    labels: answers,
    promptTokens: usage.input_tokens,
    completionTokens: usage.output_tokens,
  };
}
