import assert from "node:assert/strict";
import type { TurnSource } from "../../transcript/utterances/source";
import { LiveDecisionAnalyzer } from "./live-decision";
import { context } from "./live-decision.fixture";
export const legacyConflict = {
  kind: "self_contradiction",
  claim: 0,
  ref: 1,
  confidence: 0.99,
  severity: "high",
};
export const conflict = { ...legacyConflict, assurance: null };
export function delivery() {
  const ctx = context();
  assert(ctx.recentUtterances[0]);
  ctx.recentUtterances[0].text =
    "The sample is ready. We commit to delivering the order by Friday.";
  ctx.utterance =
    "We cannot deliver the order before Monday. We guarantee first place in search.";
  return ctx;
}
export async function decide(
  risks: unknown[],
  ctx = delivery(),
  provider: "meta" | "gemini" = "meta",
  paired = true
) {
  let prompt = "";
  const analyzer = new LiveDecisionAnalyzer({
    provider,
    grouped: true,
    paired,
    invoke: (input) => {
      prompt = input;
      return Promise.resolve({
        text: JSON.stringify({
          risks,
          corrects: ctx.correctionCandidates?.length
            ? [{ target: 0, confidence: 0.98 }]
            : undefined,
        }),
        promptTokens: 2,
        completionTokens: 1,
      });
    },
  });
  const result = await analyzer.analyze(
    ctx,
    { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
    new AbortController().signal
  );
  return { result, prompt };
}

export const placement = {
  owner: "team",
  outcome: "first place",
  force: "explicit",
};
export function literalSource(utteranceId: string, text: string): TurnSource {
  const words = text.split(" ").map((formatted, i) => ({
    formatted,
    raw: formatted,
    confidence: 1,
    speaker: 0,
    startSample: i * 800,
    endSample: (i + 1) * 800,
  }));
  return {
    sessionId: "s",
    utteranceId,
    text,
    revision: 1,
    complete: true,
    fragments: [
      {
        channel: 0,
        diarizationIndex: 0,
        start: 0,
        duration: 1,
        offset: 0,
        text,
        evidence: { complete: true, parts: [{ text, words }] },
      },
    ],
  };
}
