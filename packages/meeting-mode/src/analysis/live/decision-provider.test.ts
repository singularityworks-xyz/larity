import { expect, test } from "bun:test";
import { tier4AlertTypeLiterals, tier4SeveritySchema } from "../types";
import { decisionInstructions, singleSchemaFor } from "./decision-provider";
import {
  batchSchemaFor,
  clarityInstructions,
  correctionInstructions,
} from "./risk-batch";

test("only the Ember baseline can return a single explicit correction", () => {
  const base = singleSchemaFor("meta", false);
  const correction = singleSchemaFor("meta", true);
  expect(base.additionalProperties).toBe(false);
  expect(base.properties.alertType.enum).not.toContain("missing_clarity");
  expect(base.required).toEqual([
    "alertType",
    "severity",
    "confidence",
    "evidenceId",
  ]);
  expect(correction.required).toEqual([...base.required, "corrects"]);
  expect(correction.properties.corrects).toEqual({ type: ["string", "null"] });
  const gemini = singleSchemaFor("gemini", true);
  expect(gemini).toEqual(singleSchemaFor("gemini", false));
  expect(gemini.properties).not.toHaveProperty("corrects");
  expect(gemini.properties.alertType.enum).toEqual([...tier4AlertTypeLiterals]);
  expect(gemini.properties.severity.enum).toEqual(tier4SeveritySchema.options);
});

test("the grouped schema and prompt independently opt into corrections and follow-ups", () => {
  for (const revision of [true, false]) {
    for (const handoff of [true, false]) {
      const schema = batchSchemaFor(revision, handoff);
      const instructions = decisionInstructions(true, revision, handoff);
      const kinds = schema.properties.risks.items.properties.kind.enum;
      expect(kinds.includes("missing_clarity")).toBe(handoff);
      expect(instructions.includes(clarityInstructions)).toBe(handoff);
      expect(schema.required.includes("corrects")).toBe(revision);
      expect(instructions.includes(correctionInstructions)).toBe(revision);
    }
  }
});

test("paired decisions distinguish a prohibited action from a prohibited guarantee across prompt paths", () => {
  for (const [revision, clarity, handoff] of [
    [false, false, false],
    [true, true, false],
    [false, true, true],
  ] as const) {
    const prompt = decisionInstructions(true, revision, clarity, handoff, true);
    expect(prompt).toContain("If the rule forbids the action itself");
    expect(prompt).toContain("policy_violation with assurance null");
    expect(prompt).toContain("If the rule forbids making the promise");
    expect(
      decisionInstructions(true, revision, clarity, handoff, false)
    ).not.toContain("assurance null");
  }
});
