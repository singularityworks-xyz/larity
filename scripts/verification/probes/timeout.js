import { mock } from "bun:test";
import { strictEqual } from "node:assert/strict";
import { resolveSync as bunResolveSync, sleep as bunSleep } from "bun";
import { check } from "../check.js";

mock.module(bunResolveSync("@larity/db/redis", process.cwd()), () => ({
  publishSystemEvent: () => Promise.resolve(),
}));
process.env.GEMINI_API_KEY = "fixture-only";
let fetchCount = 0,
  aborts = 0;
const verdict = {
  alertType: "none",
  confidence: 0.95,
  shouldSurface: false,
  reasoning: "safe",
  routing: "shared",
  severity: "low",
  message: "none",
};
const held = Promise.withResolvers();
globalThis.fetch = async (req, init) => {
  const signal = init?.signal ?? req?.signal;
  fetchCount++;
  if (fetchCount === 3) {
    throw new Error("simulated failure after a successful response");
  }
  await new Promise((resolve, reject) => {
    signal?.addEventListener(
      "abort",
      () => {
        aborts++;
        reject(signal.reason);
      },
      { once: true }
    );
    held.promise.then(resolve);
  });
  return Response.json({
    candidates: [
      {
        content: { role: "model", parts: [{ text: JSON.stringify(verdict) }] },
      },
    ],
    usageMetadata: { promptTokenCount: 1234, candidatesTokenCount: 47 },
  });
};
const { Tier4DeepReasoner } = await import(
  `${process.cwd()}/packages/meeting-mode/src/analysis/tiers/tier4/tier4`
);
const instance = new Tier4DeepReasoner({ timeoutMs: 20 });
const context = {
  matchedCommitments: [],
  matchedHistoricalItems: [],
  recentUtterances: [],
  relevantConstraints: [],
  sessionId: "",
  speaker: { name: "Ada", speakerId: "1", type: "TEAM" },
  tier1Result: { detections: [] },
  topicSummary: "Fixture",
  triggerUtteranceId: "u1",
  utterance: "We are here.",
};
let settled = false;
const result = instance.reason(context).then((r) => {
  settled = true;
  return r;
});
await bunSleep(100);
console.log("held after configured deadline", { fetchCount, aborts, settled });
const deadline = [settled, aborts];
held.resolve();
await result;
const one = await instance.reason(context);
strictEqual(one.tokenCount, 1281);
const two = await instance.reason(context);
console.log({
  fetchCount,
  ok: one.response?.alertType,
  firstTokens: one.tokenCount,
  failedResponse: two.response,
  failedTokens: two.tokenCount,
});
check("usage", two.tokenCount, 1281, 0);
check("deadline", deadline, [false, 0], [true, 1]);
