import { expect, test } from "bun:test";
import type { PreloadedContextPayload } from "../../constraint/types";
import type { StoredAnalysis } from "./checkpoints";
import { LiveDecisionAnalyzer } from "./live-decision";
import { settleAnalysis } from "./sealed";

function entry(
  n: number,
  text: string,
  state: StoredAnalysis["checkpoint"]["state"] = "pending"
): StoredAnalysis {
  return {
    utterance: {
      sessionId: "s",
      utteranceId: `t${n}`,
      timestamp: n * 1000,
      channel: 0,
      duration: 1,
      startOffset: n,
      mergedCount: 1,
      confidenceScore: 1,
      wordCount: 8,
      text,
      speaker: {
        speakerId: "s-0",
        type: "TEAM",
        confidence: 1,
        userId: "ada",
        isCurrentUser: true,
        name: "Ada",
        diarizationIndices: [0],
      },
    },
    checkpoint: { state, version: 1, attempt: state === "pending" ? 0 : 1 },
  };
}
const scope = { orgId: "o", clientId: "c", meetingId: "m", sessionId: "s" };
const payload: PreloadedContextPayload = {
  ...scope,
  version: 1,
  loadedAt: 0,
  activePolicyGuardrails: [],
  calendarAgendaItems: [],
  clientNameList: [],
  keywordBlocklists: [],
  knownConstraints: [],
  openDecisions: [],
  priorCommitments: [],
};
const options = {
  scope,
  payload,
  signal: new AbortController().signal,
  save: () => Promise.resolve(true),
};
const guarantee = "I guarantee the Atlas system will always be online.";
const replacement = "Correction, the Atlas guarantee is an estimate only.";
const risky = {
  claim: 0,
  kind: "risky_commitment",
  severity: "critical",
  confidence: 1,
  ref: 0,
};
function analyzer(answers: unknown[], prompts: string[] = []) {
  return new LiveDecisionAnalyzer({
    provider: "meta",
    grouped: true,
    invoke: (prompt) => {
      prompts.push(prompt);
      return Promise.resolve({
        text: JSON.stringify(answers.shift()),
        promptTokens: 12,
        completionTokens: 8,
      });
    },
  });
}
test("meeting closure recovers private findings without any socket, respects old corrections and replays idempotently", async () => {
  const first = entry(1, guarantee);
  const last = entry(80, replacement, "deferred");
  const rows = [
    first,
    ...Array.from({ length: 70 }, (_, i) =>
      entry(i + 2, "An unrelated agenda item.", "complete")
    ),
    last,
  ];
  const prompts: string[] = [];
  const result = await settleAnalysis({
    ...options,
    rows,
    analyzer: analyzer(
      [
        { risks: [risky] },
        { risks: [], corrects: [{ target: 0, confidence: 1 }] },
      ],
      prompts
    ),
  });
  expect(result.recovered).toBe(2);
  expect(result.promptTokens).toBe(24);
  expect(first.checkpoint.outcome?.findings?.[0]?.targetUserId).toBe("ada");
  expect(prompts[0]).not.toContain(replacement);
  expect(prompts[1]).toContain(guarantee);
  expect(last.checkpoint.outcome?.corrections).toEqual([
    { utteranceId: "t1", claimIndex: 0 },
  ]);
  expect(result.revisions).toMatchObject([
    { utteranceId: "t1", remaining: "", replacementId: "t80" },
  ]);
  const retry = await settleAnalysis({
    ...options,
    rows,
    analyzer: analyzer([], prompts),
  });
  expect(retry.revisions).toEqual(result.revisions);
  expect(retry.recovered).toBe(0);
  expect(prompts).toHaveLength(2);
});

test("missing or cross-client context, lost ownership, cancellation and provider failures cannot authorize new results", async () => {
  const prompts: string[] = [];
  const source = entry(1, guarantee);
  const input = {
    ...options,
    rows: [source],
    analyzer: analyzer([{ risks: [risky] }], prompts),
  };
  expect((await settleAnalysis({ ...input, payload: null })).pending).toBe(1);
  expect(
    (
      await settleAnalysis({
        ...input,
        payload: { ...payload, clientId: "other" },
      })
    ).pending
  ).toBe(1);
  expect(
    (await settleAnalysis({ ...input, signal: AbortSignal.abort() })).pending
  ).toBe(1);
  expect(prompts.length).toBe(0);
  await expect(
    settleAnalysis({ ...input, save: () => Promise.resolve(false) })
  ).rejects.toThrow("ownership");
  expect(source.checkpoint.state).toBe("pending");
  await settleAnalysis({ ...input, analyzer: analyzer([{ risks: "broken" }]) });
  expect(source.checkpoint.state).toBe("unresolved");
  expect(source.checkpoint.outcome?.findings).toBeUndefined();
});
