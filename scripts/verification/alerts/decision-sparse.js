// Frozen replay only. Keep the proof for the selected kind mandatory.
import assert from "node:assert/strict";
import OpenAI from "openai";
import { emberRequest } from "../../../packages/meeting-mode/src/analysis/live/decision-provider";
import {
  META_API_KEY,
  META_BASE_URL,
} from "../../../packages/meeting-mode/src/env";

const changes = new Set([
  "self_contradiction",
  "client_backtrack",
  "team_inconsistency",
]);
function proof(kind) {
  if (changes.has(kind)) {
    return "comparison";
  }
  return kind === "risky_commitment" ? "assurance" : null;
}
export function sparseRequest(prompt) {
  const request = emberRequest(prompt, true, true, false, false);
  const system = request.messages[0];
  system.content = system.content
    .replace("use comparison:null", "omit comparison")
    .replaceAll("with assurance null", "without assurance")
    .replace("and assurance null", "and omit assurance")
    .replace(
      "Use null for all other kinds.",
      "Omit assurance for all other kinds."
    );
  const risks = request.response_format.json_schema.schema.properties.risks;
  const item = risks.items;
  const { kind, comparison, assurance, ...common } = item.properties;
  const proofs = { comparison, assurance };
  risks.items = {
    anyOf: ["comparison", "assurance", null].map((field) => {
      const properties = {
        kind: { ...kind, enum: kind.enum.filter((k) => proof(k) === field) },
        ...common,
      };
      if (field) {
        properties[field] = proofs[field].anyOf.find(
          (s) => s.type === "object"
        );
      }
      return { ...item, properties, required: Object.keys(properties) };
    }),
  };
  return request;
}

export function restoreProofs(text) {
  let batch;
  try {
    batch = JSON.parse(text);
  } catch {
    return text;
  }
  if (!Array.isArray(batch?.risks)) {
    return text;
  }
  for (const risk of batch.risks) {
    if (typeof risk?.kind !== "string") {
      continue;
    }
    for (const field of ["comparison", "assurance"]) {
      if (field !== proof(risk.kind) && !Object.hasOwn(risk, field)) {
        risk[field] = null;
      }
    }
  }
  return JSON.stringify(batch);
}

export function sparseDecision() {
  const client = new OpenAI({
    apiKey: META_API_KEY,
    baseURL: META_BASE_URL,
    maxRetries: 0,
  });
  return async (prompt, signal, revision, clarity, handoff) => {
    assert(!(revision || clarity || handoff));
    const result = await client.chat.completions.create(sparseRequest(prompt), {
      signal,
    });
    const choice = result.choices[0];
    return {
      text:
        choice?.finish_reason === "stop" && !choice.message.refusal
          ? restoreProofs(choice.message.content ?? "")
          : "",
      promptTokens: result.usage?.prompt_tokens ?? 0,
      completionTokens: result.usage?.completion_tokens ?? 0,
    };
  };
}
