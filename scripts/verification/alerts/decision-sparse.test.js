import { expect, test } from "bun:test";
import { emberRequest } from "../../../packages/meeting-mode/src/analysis/live/decision-provider";
import { restoreProofs, sparseRequest } from "./decision-sparse.js";

const obsolete = /comparison:null|assurance null|Use null for all other kinds/;
test("sparse replay keeps all risk kinds and the exact relevant proof schema", () => {
  const original = emberRequest("evidence", true, true, false, false);
  const request = sparseRequest("evidence");
  expect(request.messages[1]).toEqual(original.messages[1]);
  expect(request.messages[0].content).not.toMatch(obsolete);
  const full = original.response_format.json_schema.schema.properties.risks;
  const sparse = request.response_format.json_schema.schema.properties.risks;
  expect(sparse.maxItems).toBe(full.maxItems);
  const kinds = [];
  for (const branch of sparse.items.anyOf) {
    expect(branch.required.sort()).toEqual(
      Object.keys(branch.properties).sort()
    );
    for (const kind of branch.properties.kind.enum) {
      kinds.push(kind);
      for (const field of ["claim", "ref", "severity", "confidence"]) {
        expect(branch.properties[field]).toEqual(full.items.properties[field]);
      }
      const change = [
        "self_contradiction",
        "client_backtrack",
        "team_inconsistency",
      ].includes(kind);
      expect(branch.properties.comparison).toEqual(
        change ? full.items.properties.comparison.anyOf[1] : undefined
      );
      expect(branch.properties.assurance).toEqual(
        kind === "risky_commitment"
          ? full.items.properties.assurance.anyOf[1]
          : undefined
      );
    }
  }
  expect(kinds.sort()).toEqual(full.items.properties.kind.enum.sort());
});

test("restore only inapplicable nulls and leave malformed candidates identifiable", () => {
  const risks = [
    { kind: "policy_violation" },
    { kind: "risky_commitment" },
    { kind: "client_backtrack" },
    { kind: "self_contradiction", comparison: { priorClause: 1 } },
    { kind: "risky_commitment", assurance: { owner: "speaker" } },
    { kind: "information_risk", comparison: {} },
    null,
  ];
  expect(JSON.parse(restoreProofs(JSON.stringify({ risks }))).risks).toEqual([
    { ...risks[0], comparison: null, assurance: null },
    { ...risks[1], comparison: null },
    { ...risks[2], assurance: null },
    { ...risks[3], assurance: null },
    { ...risks[4], comparison: null },
    { ...risks[5], assurance: null },
    null,
  ]);
  for (const raw of ["{", "null", '{"risks":false}']) {
    expect(restoreProofs(raw)).toBe(raw);
  }
});
