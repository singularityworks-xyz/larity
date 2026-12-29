import { expect, test } from "bun:test";
import { followUpSchema, normalizeFollowUp } from "./muse-follow-up";

const other = {
  kind: "information_risk",
  claim: 1,
  ref: 3,
  confidence: 0.93,
  severity: "high",
};
const gap = { state: "open", claim: 0, ref: 2, confidence: 0.78 };
const decode = (check: unknown) =>
  JSON.parse(
    normalizeFollowUp(JSON.stringify({ gap: check, risks: [other] })) ?? "null"
  );

test("Muse must check the nominated gap separately without duplicating it in other risks", () => {
  const schema = followUpSchema();
  expect(schema.required).toContain("gap");
  expect(schema.properties.risks.items.properties.kind.enum).not.toContain(
    "missing_clarity"
  );
  expect(decode(gap).risks).toEqual([
    other,
    {
      kind: "missing_clarity",
      severity: "medium",
      claim: 0,
      ref: 2,
      confidence: 0.78,
    },
  ]);
  for (const state of ["resolved", "uncertain"]) {
    expect(decode({ ...gap, state }).risks).toEqual([other]);
  }
});

test("invalid check remains incomplete and cannot erase a sibling or fabricate a nomination", () => {
  for (const bad of [
    null,
    {},
    { ...gap, claim: -1 },
    { ...gap, confidence: 1.2 },
    { ...gap, state: "yes" },
  ]) {
    expect(decode(bad).risks).toEqual([other, null]);
  }
  expect(normalizeFollowUp(null)).toBeNull();
  expect(normalizeFollowUp("bad-json")).toBe("bad-json");
});
