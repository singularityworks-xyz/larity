import { expect, test } from "bun:test";
import type { Tier4Response } from "../types";
import { distinctRisks, readBatch } from "./risk-batch";

const risk: Tier4Response = {
  alertType: "information_risk",
  confidence: 0.51,
  severity: "high",
  shouldSurface: true,
  message: "Review disclosure",
  surfaceReason: "The current statement discloses information.",
  suggestion: "Confirm approval.",
  reasoning: "Disclosure",
  routing: "shared",
};

test("an uncertain proposal only holds a correction to the same clause", () => {
  const target = {
    utteranceId: "a",
    claimIndex: 0,
    text: "We guarantee Friday.",
  };
  const batch = {
    risks: [
      {
        kind: risk.alertType,
        confidence: risk.confidence,
        severity: "high",
        ref: 0,
        claim: 1,
      },
    ],
    corrects: [{ target: 0, confidence: 0.99 }],
  };
  expect(
    readBatch(batch, () => risk, [target], false, new Set([0])).corrections
  ).toEqual([target]);
  expect(
    readBatch(batch, () => risk, [target], false, new Set([1])).corrections
  ).toBeUndefined();
});

test("two earlier clauses cited from the same turn remain distinct", () => {
  const first = {
    ...risk,
    evidenceId: "utterance:a",
    evidenceClause: 0,
    claimIndex: 0,
  };
  const second = { ...first, evidenceClause: 1 };
  expect(distinctRisks([first, second])).toEqual([first, second]);
  expect(distinctRisks([second, first])).toEqual([second, first]);
});
