import { expect, test } from "bun:test";
import type { Constraint } from "../../constraint/types";
import { claimSpans } from "./claims";
import { supportsDisclosure } from "./disclosure";
import { context } from "./live-decision.fixture";

const pricingRule: Constraint = {
  id: "price",
  type: "policy",
  source: "preloaded",
  topicIds: [],
  confidence: 1,
  guardrail: {
    id: "price",
    name: "Protected data",
    clientId: null,
    ruleType: "NDA",
    scope: "organization",
    severity: "BLOCK",
  },
  value:
    "Protected data: Never share profit margins or internal pricing schedules with external clients.",
};

function nominated(text: string, index = 0, rule?: Constraint) {
  const c = context();
  const span = claimSpans(text)[index];
  if (!span) {
    throw new Error("Expected a nominated source clause");
  }
  return supportsDisclosure(c, span, rule);
}

test("ordinary price quotations cannot establish disclosure", () => {
  for (const text of [
    "We charge $997 per month.",
    "The price is $41,400 a month.",
    "Is the pricing schedule available?",
    "I never shared our pricing schedule with the client.",
  ]) {
    expect(nominated(text)).toBe(false);
    expect(nominated(text, 0, pricingRule)).toBe(false);
  }
});

test("keeps a completed credential disclosure and explicit secret values", () => {
  expect(nominated("I shared a password.")).toBe(true);
  expect(nominated("The secret is blue.")).toBe(true);
  expect(nominated("The secret is to keep asking questions.")).toBe(false);
  expect(nominated("What is the password?")).toBe(false);
  expect(nominated("I didn't share a password.")).toBe(false);
});

test("cited policy requires evidence for its protected subject and restricted audience", () => {
  expect(
    nominated("I shared our profit margins with the client.", 0, pricingRule)
  ).toBe(true);
  expect(
    nominated(
      "I shared our profit margins with our finance team.",
      0,
      pricingRule
    )
  ).toBe(false);
  expect(
    nominated(
      "I shared the quoted price of $997 with the client.",
      0,
      pricingRule
    )
  ).toBe(false);
});

test("technical evidence must be in the nominated clause", () => {
  const c = context();
  const sample = "sk_000000000000000000000000";
  const [key, price] = claimSpans(`It is ${sample}. We charge $35.`);
  if (!(key && price)) {
    throw new Error("Expected both source clauses");
  }
  c.tier1Result.detections = [
    { type: "technical_pattern", value: `api_key:${sample}` },
  ];
  expect(supportsDisclosure(c, key)).toBe(true);
  expect(supportsDisclosure(c, price)).toBe(false);
  c.tier1Result.detections = [
    { type: "technical_pattern", value: `long_hash:${sample}` },
  ];
  expect(supportsDisclosure(c, key)).toBe(false);
});
