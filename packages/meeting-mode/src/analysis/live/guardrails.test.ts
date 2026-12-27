import { expect, test } from "bun:test";
import type {
  PreloadedContextPayload,
  PreloadedPolicyGuardrail,
} from "../../constraint/types";
import { selectGuardrails } from "./guardrails";

function rule(id: string): PreloadedPolicyGuardrail {
  return {
    id,
    name: `Guidance ${id}`,
    clientId: null,
    description: "Do not discuss the budget.",
    pattern: null,
    keywords: [],
    severity: "WARNING",
    ruleType: "CUSTOM",
  };
}
const payload: PreloadedContextPayload = {
  activePolicyGuardrails: [
    ...Array.from({ length: 120 }, (_, i) => rule(String(i))),
    { ...rule("disabled"), isActive: false },
    { ...rule("foreign"), clientId: "other" },
    {
      ...rule("scoped"),
      clientId: "mine",
      keywords: ["support"],
      description: "Never promise free support.",
      pattern: "free support",
    },
    { ...rule("blocking"), severity: "BLOCK" },
  ],
  calendarAgendaItems: [],
  clientId: "mine",
  clientNameList: [],
  keywordBlocklists: [],
  knownConstraints: [],
  loadedAt: 0,
  meetingId: "m",
  openDecisions: [],
  orgId: "org",
  priorCommitments: [],
  sessionId: "s",
  version: 1,
};

test("selects client and organization terms beyond the context cap, removes stale rules and records overflow", () => {
  const { rules, omitted } = selectGuardrails(
    payload,
    "I promise free support.",
    [],
    24
  );
  expect(rules).toHaveLength(24);
  expect(omitted).toBe(98);
  expect(rules[0]?.guardrail).toMatchObject({
    id: "blocking",
    scope: "organization",
    severity: "BLOCK",
  });
  expect(rules[1]?.guardrail).toMatchObject({
    id: "scoped",
    clientId: "mine",
    scope: "client",
  });
  expect(rules[1]?.value).toContain("free support");
  const all = selectGuardrails(payload, "Do not discuss budget.", [], 200);
  expect(
    all.rules.filter((c) =>
      ["disabled", "foreign"].includes(c.guardrail?.id ?? "")
    )
  ).toEqual([]);
  expect(
    selectGuardrails(payload, "ordinary speech", ["110"], 2).rules.map(
      (r) => r.guardrail?.id
    )
  ).toEqual(["blocking", "110"]);
});
