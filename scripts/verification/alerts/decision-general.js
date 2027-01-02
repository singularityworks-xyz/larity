// Isolated synthetic comparison using the existing classifier account.
// Keep the decision schema and instructions identical to the Ember arm.
import assert from "node:assert/strict";
import OpenAI from "openai";
import { emberRequest } from "../../../packages/meeting-mode/src/analysis/live/decision-provider";
import {
  GENERALCOMPUTE_API_KEY,
  GENERALCOMPUTE_BASE_URL,
  GENERALCOMPUTE_TIER2_MODEL,
} from "../../../packages/meeting-mode/src/env";

export const generalModel = "gpt-oss-120b";
export function generalRequest(prompt) {
  const { max_completion_tokens, ...body } = emberRequest(
    prompt,
    true,
    true,
    false,
    false
  );
  return {
    ...body,
    model: generalModel,
    reasoning_effort: "low",
    max_tokens: max_completion_tokens,
  };
}
export function generalDecision() {
  assert(
    GENERALCOMPUTE_API_KEY &&
      GENERALCOMPUTE_TIER2_MODEL === generalModel &&
      GENERALCOMPUTE_BASE_URL === "https://api.generalcompute.com/v1",
    "Unexpected synthetic replay configuration"
  );
  const client = new OpenAI({
    apiKey: GENERALCOMPUTE_API_KEY,
    baseURL: GENERALCOMPUTE_BASE_URL,
    maxRetries: 0,
  });
  return async (prompt, signal, revision, clarity, handoff) => {
    assert(!(revision || clarity || handoff));
    const result = await client.chat.completions.create(
      generalRequest(prompt),
      { signal }
    );
    const choice = result.choices[0];
    return {
      text:
        choice?.finish_reason === "stop" && !choice.message.refusal
          ? (choice.message.content ?? "")
          : "",
      promptTokens: result.usage?.prompt_tokens ?? 0,
      completionTokens: result.usage?.completion_tokens ?? 0,
    };
  };
}
