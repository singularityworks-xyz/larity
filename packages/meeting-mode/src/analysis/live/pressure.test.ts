import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { conflict, decide, delivery } from "./comparison.fixture";

function external(utterance: string, prior = "We have a call today.") {
  const ctx = delivery();
  ctx.utterance = utterance;
  ctx.triggerTimestamp = 10_000;
  ctx.speaker = {
    speakerId: "client",
    name: "Client",
    confidence: 1,
    type: "EXTERNAL",
    isCurrentUser: false,
    diarizationIndices: [1001],
  };
  assert(ctx.recentUtterances[0]);
  ctx.recentUtterances = [
    { ...ctx.recentUtterances[0], speaker: { ...ctx.speaker }, text: prior },
  ];
  return ctx;
}
const pressure = {
  ...conflict,
  kind: "pressure_detected",
  comparison: null,
  ref: 0,
};
test("a nominated feeling, inquiry or reported ultimatum cannot establish external pressure", async () => {
  for (const text of [
    "Could we schedule a signing date?",
    "I feel anxious about timing.",
    "Sign today or explain why we cancel these orders.",
    "If you fail to see why we cancel these orders, ask us.",
    "If you refuse to sign, we will terminate the contract but that is just an example.",
    "The CEO is upset.",
    "Sign the order now.",
    "He said, sign the order or we will cancel.",
    "We will not cancel if you refuse.",
    "Sign today or we will cancel, but that is just an example.",
  ]) {
    const { result } = await decide([pressure], external(text));
    expect(result.responses).toHaveLength(0);
    expect(result.incomplete).toBe(true);
  }
});

test("a direct ultimatum needs no previous demand but still requires attribution", async () => {
  for (const text of [
    "Sign this immediately or I will cancel your existing contract.",
    "Approve the terms today or we walk away.",
    "If you refuse to sign we will terminate the contract.",
  ]) {
    const ctx = external(text);
    expect((await decide([pressure], ctx)).result.response?.routing).toBe(
      "shared"
    );
    ctx.speaker.nameDisputed = true;
    expect((await decide([pressure], ctx)).result.responses).toHaveLength(0);
  }
});

test("two urgent demands need a distinct earlier turn by that external speaker with the same demand", async () => {
  const repeated = { ...pressure, ref: 1 };
  const ctx = external(
    "Approve the order immediately.",
    "Approve the order now."
  );
  for (const provider of ["meta", "gemini"] as const) {
    const { result } = await decide([repeated], ctx, provider);
    expect(result.response).toMatchObject({
      alertType: "pressure_detected",
      routing: "shared",
      evidenceId: "utterance:s:0",
      evidenceClause: 0,
    });
    expect(result.response?.surfaceReason).toContain("Approve the order now.");
  }
  const prior = ctx.recentUtterances[0];
  assert(prior);
  for (const change of [
    { text: "Approve the refund now." },
    { text: "Approve the order?" },
    { timestamp: 10_000 },
    { timestamp: 9500 },
    { duration: 0 },
    { utteranceId: ctx.triggerUtteranceId },
    { speaker: { ...ctx.speaker, speakerId: "another" } },
    { speaker: { ...ctx.speaker, diarizationIndices: [1999] } },
  ]) {
    ctx.recentUtterances = [{ ...prior, ...change }];
    expect((await decide([repeated], ctx)).result.responses).toHaveLength(0);
  }
});

test("an invalid pressure claim leaves an independently verified ultimatum intact", async () => {
  const ctx = external("Could we sign today? Sign now or we walk away.");
  const { result } = await decide([pressure, { ...pressure, claim: 1 }], ctx);
  expect(result.responses).toHaveLength(1);
  expect(result.response?.claimIndex).toBe(1);
  expect(result.incomplete).toBe(true);
});

test("baseline pressure handling remains frozen", async () => {
  const { result } = await decide(
    [
      {
        kind: pressure.kind,
        ref: 0,
        claim: 0,
        confidence: 0.99,
        severity: "high",
      },
    ],
    external("Could we schedule a signing date?"),
    "meta",
    false
  );
  expect(result.response?.alertType).toBe("pressure_detected");
});
