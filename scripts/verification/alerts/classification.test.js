import { expect, test } from "bun:test";
import { classificationScore } from "./classification.js";
import { pairedRounds } from "./classifier-trial";
import { verificationCases } from "./english-classification";

test("control speech with spurious risk signals and partial multi-risk matches fail the benchmark", () => {
  const quiet = { intent: "general", signals: [] };
  const value = { intent: "general", riskSignals: ["pressure"] };
  expect(classificationScore(quiet, value).passed).toBe(false);
  expect(classificationScore(quiet, { ...value, riskSignals: [] }).passed).toBe(
    true
  );
  expect(classificationScore(quiet, { intent: "general" }).passed).toBe(false);
  const two = { intent: "general", signals: ["pressure", "escalation"] };
  expect(classificationScore(two, value).passed).toBe(false);
  expect(
    classificationScore(two, { ...value, riskSignals: two.signals }).passed
  ).toBe(true);
  expect(
    classificationScore({ intent: "general", forbidden: ["pressure"] }, value)
      .passed
  ).toBe(false);
});

test("fallback predictions, missing extraction and lost signals cannot count as full classifier passes", () => {
  const expected = {
    intent: "commitment",
    type: "price",
    amount: 2300,
    signal: "pricing_discussed",
  };
  const value = {
    intent: "commitment",
    commitmentType: "price",
    extractedData: { amount: 2300 },
    riskSignals: ["pricing_discussed"],
  };
  expect(classificationScore(expected, value)).toMatchObject({
    passed: true,
    intent: true,
    detail: true,
  });
  expect(classificationScore(expected, value, true)).toMatchObject({
    passed: false,
    intent: false,
  });
  expect(
    classificationScore(expected, { ...value, extractedData: {} }).passed
  ).toBe(false);
  expect(
    classificationScore(expected, { ...value, riskSignals: [] }).passed
  ).toBe(false);
  expect(classificationScore(expected, null).passed).toBe(false);
});

test("each of thirty additional cases is paired five times and alternates the first prompt", () => {
  const order = pairedRounds(verificationCases);
  expect(order).toHaveLength(300);
  for (const [id] of verificationCases) {
    const items = order.filter((t) => t.row[0] === id);
    expect(items).toHaveLength(10);
    const first = items.filter((_t, i) => i % 2 === 0).map((t) => t.variant);
    expect(new Set(first).size).toBe(2);
    expect(first.every((v, i) => !i || first[i - 1] !== v)).toBe(true);
    for (let i = 0; i < 10; i += 2) {
      expect(items[i].variant).not.toBe(items[i + 1].variant);
      expect(items[i].rep).toBe(items[i + 1].rep);
    }
  }
});
