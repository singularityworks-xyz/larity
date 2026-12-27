import { expect, test } from "bun:test";
import { classificationScore } from "./classification.js";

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
