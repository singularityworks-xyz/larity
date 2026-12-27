import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import OpenAI from "openai";
import {
  buildTier2Request,
  TIER2_CLASSIFICATION_PROMPT,
  Tier2Classifier,
} from "../../../packages/meeting-mode/src/analysis/tiers/tier2/tier2";
import {
  EMBER_MODEL,
  LIVE_CLASSIFIER_MODEL,
  META_API_KEY,
  META_BASE_URL,
} from "../../../packages/meeting-mode/src/env";
import { classificationScore, inputFor, suite } from "./classification";
import { verificationCases } from "./english-classification";
import { emberUsd } from "./usage";

export function pairedRounds(rows) {
  const pairs = [];
  for (let rep = 1; rep <= 5; rep++) {
    for (const [i] of rows.entries()) {
      const slot = (i + rep * 7) % rows.length;
      const row = rows[slot];
      for (const variant of (slot + rep) % 2
        ? ["base", "compact"]
        : ["compact", "base"]) {
        pairs.push({ rep, variant, row });
      }
    }
  }
  return pairs;
}

function classifier(client, prompt) {
  return new Tier2Classifier({
    invoke: async (input, timeout) => {
      const request = buildTier2Request(input);
      request.messages[0].content = prompt;
      const response = await client.chat.completions.create(request, {
        timeout,
      });
      return {
        text: response.choices[0]?.message?.content ?? "",
        promptTokens: response.usage?.prompt_tokens ?? 0,
        completionTokens: response.usage?.completion_tokens ?? 0,
      };
    },
  });
}
async function run() {
  const [live, candidate, reference] = process.argv.slice(2);
  assert(
    live === "--live" && candidate && META_API_KEY,
    "Pass --live and a prompt file with the Meta key configured in the environment"
  );
  assert.equal(LIVE_CLASSIFIER_MODEL, EMBER_MODEL);
  const client = new OpenAI({
    apiKey: META_API_KEY,
    baseURL: META_BASE_URL,
    maxRetries: 0,
  });
  const read = (file) => readFileSync(file, "utf8").trim();
  const base = reference ? read(reference) : TIER2_CLASSIFICATION_PROMPT;
  const compact = read(candidate);
  assert(compact && base && compact !== base);
  const digest = (prompt) => createHash("sha256").update(prompt).digest("hex");
  console.log(
    JSON.stringify({
      model: LIVE_CLASSIFIER_MODEL,
      base: digest(base),
      candidate: digest(compact),
    })
  );
  const variants = {
    base: classifier(client, base),
    compact: classifier(client, compact),
  };
  for (const { variant, rep, row } of [
    { variant: "base", rep: 0, row: suite[0] },
    { variant: "compact", rep: 0, row: suite[0] },
    ...pairedRounds(verificationCases),
  ]) {
    const [id, text, expected] = row;
    const input = inputFor(text, expected);
    const start = performance.now();
    const r = await variants[variant].classify(input);
    const ms = Math.round(performance.now() - start);
    const score = classificationScore(expected, r.classification, r.isFallback);
    const { promptTokens: p = 0, completionTokens: c = 0 } = r;
    console.log(
      JSON.stringify({
        variant,
        rep,
        id,
        ...score,
        pass: score.passed,
        fail: r.isFallback,
        ms,
        p,
        c,
        knownUsd: emberUsd(p, c),
        ...(score.passed
          ? {}
          : {
              guess: r.classification.intent,
              signals: r.classification.riskSignals,
            }),
      })
    );
  }
}
if (import.meta.main) {
  await run();
}
