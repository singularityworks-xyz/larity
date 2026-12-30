import { expect, test } from "bun:test";
import { frozenCases, order, scoreDecision } from "./commercial-decisions.js";

test("refusal and reversal differ only by an earlier binding statement", () => {
  const a = frozenCases.find((c) => c.id === "refusal");
  const b = frozenCases.find((c) => c.id === "reversal");
  expect(a.text).toBe(b.text);
  expect(a.prior).toBeUndefined();
  expect(b.prior).toBe(frozenCases[0].text);
  expect(scoreDecision(a, { alerts: [], failed: false })).toBe(true);
  expect(scoreDecision(b, { alerts: [], failed: false })).toBe(false);
  expect(scoreDecision(a, { alerts: [], failed: true })).toBe(false);
});
test("both arms see each case five times, alternating first position", () => {
  expect(order).toHaveLength(80);
  for (const c of frozenCases) {
    expect(order.filter((x) => x.id === c.id).map((x) => x.compact)).toEqual([
      false,
      true,
      true,
      false,
      false,
      true,
      true,
      false,
      false,
      true,
    ]);
  }
});
test("partial, wrong severity, wrong audience or duplicate alerts cannot pass", () => {
  const item = frozenCases.find((c) => c.id === "clean");
  const alert = {
    category: "policy_violation",
    recipient: "team",
    ruleId: "free",
    ruleName: "Paid support",
    severity: "critical",
  };
  expect(scoreDecision(item, { alerts: [alert], failed: false })).toBe(true);
  for (const patch of [
    { severity: "high" },
    { recipient: "ada" },
    { ruleName: "other" },
    { ruleId: "other" },
  ]) {
    expect(
      scoreDecision(item, { alerts: [{ ...alert, ...patch }], failed: false })
    ).toBe(false);
  }
  expect(scoreDecision(item, { alerts: [alert, alert], failed: false })).toBe(
    false
  );
  expect(scoreDecision(item, { alerts: [alert], failed: true })).toBe(false);
});
