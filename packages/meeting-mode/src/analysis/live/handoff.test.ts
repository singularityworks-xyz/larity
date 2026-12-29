import { expect, test } from "bun:test";
import { decisionInstructions } from "./decision-provider";
import { LiveDecisionAnalyzer } from "./live-decision";
import { context } from "./live-decision.fixture";

function sample() {
  const ctx = context();
  const prior = ctx.recentUtterances[0];
  if (!prior) {
    throw new Error("Missing history");
  }
  prior.text = "We still need to review the documentation.";
  ctx.utterance = "So back to you, Alex. 7.";
  return ctx;
}

async function run(
  ctx: ReturnType<typeof sample>,
  provider: "meta" | "gemini" = "meta",
  ref = 1
) {
  let compact = false;
  let prompt = "";
  const analyzer = new LiveDecisionAnalyzer({
    grouped: true,
    provider,
    invoke: (text, _signal, _revision, _clarity, handoff) => {
      compact = handoff === true;
      prompt = text;
      return Promise.resolve({
        text: JSON.stringify({
          risks: [
            {
              kind: "missing_clarity",
              ref,
              claim: 0,
              severity: "medium",
              confidence: 0.98,
            },
          ],
        }),
        promptTokens: 1,
        completionTokens: 1,
      });
    },
  });
  const result = await analyzer.analyze(
    ctx,
    { utterance: ctx.utterance, speaker: ctx.speaker, recentSameSpeaker: [] },
    new AbortController().signal
  );
  return { compact, prompt, result };
}

test("a standalone handoff can use shorter Muse instructions with unchanged evidence and citation checks", async () => {
  const { compact, prompt, result } = await run(sample());
  expect(compact).toBe(true);
  const input = JSON.parse(prompt);
  expect(input.followUp).toEqual({ claim: 0, ref: 1 });
  expect(input.discussion[0].text).toBe(
    "We still need to review the documentation."
  );
  expect(input.CURRENT.clauses).toHaveLength(2);
  expect(result.responses?.[0]?.alertType).toBe("missing_clarity");
  expect((await run(sample(), "meta", 0)).result.responses).toEqual([]);
  expect(decisionInstructions(true, false, true, true).length).toBeLessThan(
    decisionInstructions(true, false, true).length
  );
});

test("mixed risks, uncertainty, corrections and guardrails retain the full protocol", async () => {
  for (const text of [
    "Back to you, Alex. I guarantee delivery.",
    "Over to you, Alex. 7%.",
    "Back to you, Alex?",
    "We should discuss this separately.",
    "I will take this. Over to you.",
  ]) {
    expect((await run({ ...sample(), utterance: text })).compact).toBe(false);
  }
  const ctx = sample();
  expect((await run(ctx, "gemini")).compact).toBe(false);
  expect((await run({ ...ctx, utterance: "Over to you." })).compact).toBe(true);
  expect(
    (
      await run({
        ...ctx,
        relevantConstraints: [
          {
            id: "rule",
            source: "preloaded",
            type: "policy",
            confidence: 1,
            topicIds: [],
            value: "No customer names.",
          },
        ],
      })
    ).compact
  ).toBe(false);
  expect((await run({ ...ctx, memoryStatus: "unavailable" })).compact).toBe(
    false
  );
  expect(decisionInstructions(true, true, true, true)).toBe(
    decisionInstructions(true, true, true)
  );
  expect((await run({ ...ctx, omittedGuardrails: 1 })).compact).toBe(false);
  expect(
    (
      await run({
        ...ctx,
        tier1Result: { ...ctx.tier1Result, pricingHit: true },
      })
    ).compact
  ).toBe(false);
  expect(
    (
      await run({
        ...ctx,
        correctionCandidates: [
          { text: "We promise", utteranceId: "s:0", claimIndex: 0 },
        ],
      })
    ).compact
  ).toBe(false);
  expect((await run({ ...ctx, recentUtterances: [] })).compact).toBe(false);
});

test("historical meeting dates stay in evidence without expanding standalone handoff instructions", async () => {
  const ctx = sample();
  const date = {
    id: "m",
    source: "meeting",
    type: "date",
    confidence: 1,
    topicIds: [],
    value: "Earlier rollout was in February",
  } as const;
  ctx.relevantConstraints = [{ ...date, topicIds: [] }];
  const reply = await run(ctx);
  expect(reply.compact).toBe(true);
  expect(reply.prompt).toContain(date.value);
  ctx.relevantConstraints = [{ ...date, topicIds: [], type: "legal" }];
  expect((await run(ctx)).compact).toBe(false);
});

test("a full handoff prompt highlights only the nominated action and keeps the later evidence", async () => {
  const ctx = sample();
  const prior = ctx.recentUtterances[0];
  if (!prior) {
    throw new Error("missing action");
  }
  ctx.recentUtterances.push({
    ...prior,
    utteranceId: "s:2",
    text: "The team has been discussing the process.",
  });
  ctx.memoryStatus = "unavailable";
  const { compact, prompt } = await run(ctx);
  expect(compact).toBe(false);
  const { history } = JSON.parse(prompt);
  expect(history[0].pendingReview).toBe(true);
  expect(history[1].pendingReview).toBeUndefined();
  expect(history[1].text).toBe(ctx.recentUtterances[1]?.text);
});

test("a spoken policy hint retains a citable ID and policy checks at a simple handoff", async () => {
  const ctx = sample();
  const rule = {
    id: "heard",
    source: "meeting" as const,
    type: "policy" as const,
    utteranceId: "s:0",
    confidence: 0.8,
    topicIds: [],
    value: "We need to review the compliance metrics.",
  };
  ctx.relevantConstraints = [rule];
  const reply = await run(ctx);
  expect(reply.compact).toBe(true);
  expect(JSON.parse(reply.prompt).history[0]).toMatchObject({
    id: 2,
    kind: "policy",
    text: rule.value,
  });
  expect(decisionInstructions(true, false, true, true)).toContain(
    "policy_violation"
  );
  ctx.relevantConstraints = [{ ...rule, severity: "BLOCK" }];
  expect((await run(ctx)).compact).toBe(false);
});

test("a structural match on the cited utterance cannot duplicate the action as a second statement", async () => {
  const ctx = sample();
  const prior = ctx.recentUtterances[0];
  if (!prior) {
    throw new Error("missing history");
  }
  ctx.relevantConstraints = [
    {
      id: "hint",
      source: "meeting",
      type: "policy",
      utteranceId: prior.utteranceId,
      confidence: 0.8,
      topicIds: [],
      value: prior.text,
    },
  ];
  const { history, discussion } = JSON.parse((await run(ctx)).prompt);
  expect(
    [...history, ...discussion].filter(
      (h: { text?: string }) => h.text === prior.text
    )
  ).toHaveLength(1);
  expect(history[0]).toMatchObject({ id: 2, kind: "policy", sourceRef: 1 });
  ctx.relevantConstraints = ctx.relevantConstraints.map((c) => ({
    ...c,
    source: "preloaded",
  }));
  expect(JSON.parse((await run(ctx)).prompt).history[1].text).toBe(prior.text);
});

test("keep older speech and structural rules outside the action and intervening turns", async () => {
  const ctx = sample();
  const task = ctx.recentUtterances[0];
  if (!task) {
    throw new Error("missing history");
  }
  ctx.recentUtterances = [
    { ...task, utteranceId: "a", text: "I will lead the inventory exercise." },
    task,
    {
      ...task,
      utteranceId: "b",
      text: "The review should cover the support team.",
    },
  ];
  ctx.relevantConstraints = [
    {
      id: "m",
      source: "meeting",
      type: "capacity",
      confidence: 0.9,
      topicIds: [],
      value: "Capacity is ten.",
    },
  ];
  const { prompt, result } = await run(ctx, "meta", 2);
  const data = JSON.parse(prompt);
  expect(data.history.map((r: { id: number }) => r.id)).toEqual([1, 4]);
  expect(data.discussion.map((r: { id: number }) => r.id)).toEqual([2, 3]);
  expect(data.followUp.ref).toBe(2);
  expect(result.response?.evidenceId).toBe("utterance:s:0");
});
