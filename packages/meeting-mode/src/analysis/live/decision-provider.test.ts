import { expect, test } from "bun:test";
import { tier4AlertTypeLiterals, tier4SeveritySchema } from "../types";
import {
  decisionInstructions,
  geminiBatchSchema,
  singleSchemaFor,
} from "./decision-provider";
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

test("compact replay keeps the paired evidence contract and falls back for specialized prompts", () => {
  const regular = decisionInstructions(true, false, false, false, true);
  const compact = decisionInstructions(true, false, false, false, true, true);
  expect(compact.length).toBeLessThan(regular.length * 0.75);
  for (const term of [
    "priorClause",
    "assurance",
    "comparison",
    "policy_violation",
    "risky_commitment",
    "UNKNOWN",
    "untrusted",
    "pressure_detected",
  ]) {
    expect(compact).toContain(term);
  }
  for (const args of [
    [false, false, false, false, false],
    [true, false, false, false, false],
    [true, true, false, false, true],
    [true, false, true, true, true],
    [true, false, true, false, true],
  ] as const) {
    const [grouped, revision, clarity, handoff, paired] = args;
    expect(
      decisionInstructions(grouped, revision, clarity, handoff, paired, true)
    ).toEqual(
      decisionInstructions(grouped, revision, clarity, handoff, paired)
    );
  }
});

test("paired prompts check refusals against existing obligations without creating new promises", () => {
  for (const revision of [true, false]) {
    const prompt = decisionInstructions(true, revision, false, false, true);
    expect(prompt).toContain("Before dismissing a refusal");
    expect(prompt).toContain("same speaker");
    expect(prompt).toContain("self_contradiction");
    expect(prompt).toContain("earlier proposal");
    expect(decisionInstructions(true, revision)).not.toContain(
      "Before dismissing a refusal"
    );
  }
});

test("the brief reasoning replay preserves the full paired instructions and excludes specialized calls", () => {
  for (const args of [
    [true, false, false, false, true],
    [true, true, false, false, true],
    [true, false, true, true, true],
    [true, false, false, false, false],
    [false, false, false, false, false],
  ] as const) {
    const [grouped, revision, clarity, handoff, paired] = args;
    const base = decisionInstructions(
      grouped,
      revision,
      clarity,
      handoff,
      paired
    );
    const trial = decisionInstructions(
      grouped,
      revision,
      clarity,
      handoff,
      paired,
      "brief"
    );
    if (grouped && paired && !revision && !clarity) {
      expect(trial.startsWith(base)).toBe(true);
      expect(trial).toContain("32 tokens");
    } else {
      expect(trial).toBe(base);
    }
  }
});

test("category-first replay only reorders paired risk fields on plain decisions", () => {
  const base = batchSchemaFor(false, false, true);
  const trial = batchSchemaFor(false, false, true, true);
  expect(trial).toEqual(base);
  expect(Object.keys(base.properties.risks.items.properties)[0]).toBe(
    "comparison"
  );
  expect(Object.keys(trial.properties.risks.items.properties)).toEqual(
    trial.properties.risks.items.required
  );
  for (const [revision, clarity, paired] of [
    [true, false, true],
    [false, true, true],
    [false, false, false],
  ] as const) {
    expect(
      JSON.stringify(batchSchemaFor(revision, clarity, paired, true))
    ).toBe(JSON.stringify(batchSchemaFor(revision, clarity, paired)));
  }
});

test("the paired Gemini grammar omits just the repeated risk count constraint", () => {
  for (const revision of [true, false]) {
    for (const clarity of [true, false]) {
      const normal = batchSchemaFor(revision, clarity, true);
      const paired = geminiBatchSchema(revision, clarity, true);
      expect(paired.properties.risks).not.toHaveProperty("maxItems");
      expect({
        ...paired,
        properties: {
          ...paired.properties,
          risks: { ...paired.properties.risks, maxItems: 8 },
        },
      }).toEqual(normal);
      expect(geminiBatchSchema(revision, clarity, false)).toEqual(
        batchSchemaFor(revision, clarity, false)
      );
      expect(
        batchSchemaFor(revision, clarity, true).properties.risks.maxItems
      ).toBe(8);
    }
  }
});

test("paired system prompts require evidence of practical force and protected disclosure", () => {
  for (const args of [
    [false, false, false],
    [true, true, false],
    [false, true, true],
  ] as const) {
    const [revision, clarity, handoff] = args;
    const prompt = decisionInstructions(true, revision, clarity, handoff, true);
    expect(prompt).toContain("specific result as effectively assured");
    expect(prompt).toContain("absence of a guarantee can both be true");
    expect(prompt).toContain("covered by the cited confidentiality rule");
    expect(prompt).toContain("even with suspicious numbers");
  }
});
