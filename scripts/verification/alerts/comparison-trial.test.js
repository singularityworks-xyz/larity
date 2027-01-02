import { expect, test } from "bun:test";
import { LiveDecisionAnalyzer } from "../../../packages/meeting-mode/src/analysis/live/live-decision";
import { comparisonCases } from "./comparison-cases.js";
import { evaluateComparison } from "./comparison-trial.js";

function analyzer(risks, promptTokens = 100) {
  return new LiveDecisionAnalyzer({
    grouped: true,
    provider: "meta",
    invoke: () =>
      Promise.resolve({
        text: JSON.stringify({ risks }),
        promptTokens,
        completionTokens: 10,
      }),
  });
}
const candidate = {
  kind: "self_contradiction",
  ref: 1,
  claim: 0,
  severity: "high",
  confidence: 0.99,
};

test("every paired control has identical history, and neither flooding nor silence can pass both sides", async () => {
  expect(new Set(comparisonCases.map((c) => c.id)).size).toBe(14);
  for (let i = 0; i < comparisonCases.length; i += 2) {
    const control = comparisonCases[i],
      reversal = comparisonCases[i + 1];
    expect(reversal.prior).toBe(control.prior);
    expect(reversal.role).toBe(control.role);
    const flood = analyzer([{ ...candidate, kind: reversal.expected }]);
    expect((await evaluateComparison(flood, control)).pass).toBe(false);
    expect((await evaluateComparison(flood, reversal)).pass).toBe(true);
    expect((await evaluateComparison(analyzer([]), control)).pass).toBe(true);
    expect((await evaluateComparison(analyzer([]), reversal)).pass).toBe(false);
  }
});
test("a malformed or unmetered decision cannot pass as quiet and a wrong severity cannot earn credit", async () => {
  const [control, reversal] = comparisonCases;
  for (const invalid of [analyzer([], 0), analyzer([{}])]) {
    expect(await evaluateComparison(invalid, control)).toMatchObject({
      failed: true,
      pass: false,
    });
  }
  expect(
    (
      await evaluateComparison(
        analyzer([{ ...candidate, severity: "critical" }]),
        reversal
      )
    ).pass
  ).toBe(false);
});
