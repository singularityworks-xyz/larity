import { expect, test } from "bun:test";
import type {
  PreloadedContextPayload,
  PreloadedPolicyGuardrail,
} from "../../constraint/types";
import { isTimeSensitive, selectGuardrails } from "./guardrails";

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

test("more blocking rules than fit never overflow the live prompt or bury the only exact match", () => {
  const rules = [
    ...Array.from({ length: 51 }, (_, i) => ({
      ...rule(String(i)),
      severity: "BLOCK",
    })),
    {
      ...rule("scoped"),
      keywords: ["refund"],
      description: "External refunds require approval.",
    },
    { ...rule("foreign"), clientId: "other", keywords: ["refund"] },
    { ...rule("disabled"), isActive: false, keywords: ["refund"] },
    { ...rule("ignored"), description: "Review unrelated warranties." },
  ];
  const chosen = selectGuardrails(
    { ...payload, activePolicyGuardrails: rules },
    "Issue the refund.",
    [],
    24
  );
  expect(chosen.rules).toHaveLength(24);
  expect(chosen.rules.some((c) => c.guardrail?.id === "scoped")).toBe(true);
  expect(chosen.deferred.map((p) => p.length)).toEqual([24, 5]);
  const included = [...chosen.rules, ...chosen.deferred.flat()].map(
    (r) => r.guardrail?.id
  );
  expect(new Set(included).size).toBe(53);
  for (const missing of ["disabled", "foreign"]) {
    expect(included).not.toContain(missing);
  }
  expect(chosen.omitted).toBe(29);
});

test("large policy descriptions stay intact across bounded requests", () => {
  const big = Array.from({ length: 24 }, (_, i) => ({
    ...rule(String(i)),
    description: `refund ${"a".repeat(1990)}`,
  }));
  const chosen = selectGuardrails(
    { ...payload, activePolicyGuardrails: big },
    "Allow a refund",
    [],
    24
  );
  expect(chosen.rules.length).toBeLessThan(big.length);
  const pages = [chosen.rules, ...chosen.deferred];
  expect(pages.flat()).toHaveLength(24);
  for (const page of pages) {
    expect(
      page.reduce((total, r) => total + r.value.length, 0)
    ).toBeLessThanOrEqual(12_000);
    expect(page.every((r) => r.value.endsWith("a".repeat(1990)))).toBe(true);
  }
});

test("protects urgent cues and exact active rule keywords only within their client", () => {
  for (const text of [
    "They disclosed the source files.",
    "The password is on this slide.",
    "We’ll deliver before Monday.",
    "Can you waive the initial fee?",
    "The refund is guaranteed.",
    "Let's discuss this offline.",
    "Over to you.",
  ]) {
    expect(isTimeSensitive(text, null)).toBe(true);
  }
  expect(isTimeSensitive("We discussed delivery.", payload)).toBe(false);
  expect(isTimeSensitive("Let's talk about support.", payload)).toBe(true);
  const foreign = { ...payload, clientId: "other" };
  expect(isTimeSensitive("Let's talk about support.", foreign)).toBe(false);
  expect(
    isTimeSensitive("Let's talk about support.", {
      ...payload,
      activePolicyGuardrails: [
        { ...rule("off"), keywords: ["support"], isActive: false },
      ],
    })
  ).toBe(false);
});

test("warning overflow stays recoverable and policy keywords respect word boundaries", () => {
  const activePolicyGuardrails = [
    ...Array.from({ length: 24 }, (_, i) => rule(String(i))),
    { ...rule("later"), keywords: ["ann", "शुल्क"] },
  ];
  const context = { ...payload, activePolicyGuardrails };
  expect(isTimeSensitive("Annual fees are due.", context)).toBe(false);
  expect(isTimeSensitive("बताएं शुल्क।", context)).toBe(true);
  expect(
    selectGuardrails(context, "Ordinary speech.", [], 24)
      .deferred.flat()
      .map((item) => item.guardrail?.id)
  ).toEqual(["later"]);
});
