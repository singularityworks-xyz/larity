import { expect, test } from "bun:test";
import { ALERT_PRIORITY } from "../../../packages/meeting-mode/src/alerts/types";
import { cases, coverage, periodCases } from "./english.js";
import { scoreLive } from "./score.js";

const expected = [
  {
    claim: "date",
    category: "self_contradiction",
    recipient: "speaker",
    critical: false,
    speechEndMs: 200,
  },
  {
    claim: "discount",
    category: "policy_violation",
    recipient: "speaker",
    critical: true,
    speechEndMs: 1000,
  },
];
const sample = () => ({
  session: "one",
  id: "paired",
  expected,
  renders: expected.map((risk, i) => ({
    ...risk,
    id: String(i),
    session: "one",
    renderedMs: risk.speechEndMs + 1200,
  })),
  withdrawals: [],
  errors: [],
  charges: [0.02],
  evaluations: 1,
  accounted: 1,
});

test("covers every category and includes paired controls", () => {
  expect(Object.keys(coverage).sort()).toEqual(
    Object.keys(ALERT_PRIORITY).sort()
  );
  expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  for (const category of Object.keys(coverage)) {
    expect(
      cases.some((c) => c.expected.some((r) => r.category === category))
    ).toBe(true);
    expect(
      cases.some((c) => c.control === category && !c.expected.length)
    ).toBe(true);
  }
});
test("one shared and one personal risk must be scored separately", () => {
  const run = sample();
  const result = scoreLive([run]);
  expect(result).toMatchObject({
    precision: 1,
    recall: 1,
    criticalRecall: 1,
    p50: 1200,
    p95: 1200,
    eligible: true,
    chargeUsd: 0.02,
  });
  run.renders[0].recipient = "teammate";
  expect(scoreLive([run])).toMatchObject({
    wrongRecipient: 1,
    recall: 0.5,
    precision: 0.5,
    eligible: false,
  });
});
test("recovered, premature, foreign, and duplicate warnings cannot improve scores", () => {
  const run = sample();
  run.renders[0].renderedMs = 199;
  run.renders[1].recovered = true;
  expect(scoreLive([run])).toMatchObject({
    early: 1,
    recovered: 1,
    p95: null,
    recall: 0,
    criticalRecall: 0,
    eligible: false,
  });
  const repeat = sample();
  repeat.renders.push({ ...repeat.renders[1], id: "another-id" });
  repeat.renders[0].session = "two";
  expect(scoreLive([repeat])).toMatchObject({
    duplicates: 1,
    leaks: 1,
    eligible: false,
  });
});
test("enforces strict latency, accounting and correction gates", () => {
  const run = sample();
  run.renders[1].renderedMs = 3000;
  run.accounted = 0;
  run.withdrawals = [{ id: "0", recipient: "speaker" }];
  expect(scoreLive([run])).toMatchObject({
    p95: 2000,
    late: 1,
    unaccounted: 1,
    wrongWithdrawals: 1,
    eligible: false,
  });
  expect(() => scoreLive([run, run])).toThrow("duplicate");
  expect(() => scoreLive([])).toThrow("empty");
  expect(() => scoreLive([{ ...sample(), charges: [-1] }])).toThrow();
});

test("replays speaker, topic and agenda fixtures through the production detectors", async () => {
  const { replayState } = await import("./decisions.js");
  for (const item of cases.filter((c) => c.state)) {
    expect(replayState(item).map((a) => a.category)).toEqual(
      item.expected.map((r) => r.category)
    );
  }
});

test("requires every English case and both recipients of shared alerts", async () => {
  const { scoreEnglish } = await import("./report.js");
  const traces = cases.map((c) => ({
    ...sample(),
    id: c.id,
    endByClaim: Object.fromEntries(c.expected.map((r) => [r.claim, 500])),
    renders: c.expected.flatMap((r) =>
      (r.recipient === "team" ? ["speaker", "teammate"] : ["speaker"]).map(
        (recipient) => ({
          ...r,
          recipient,
          id: r.claim,
          session: "one",
          renderedMs: 1300,
        })
      )
    ),
  }));
  expect(scoreEnglish(traces).eligible).toBe(true);
  expect(() => scoreEnglish(traces.slice(1))).toThrow("incomplete");
  traces.find((t) => t.id === "hotel").renders.pop();
  expect(scoreEnglish(traces).eligible).toBe(false);
});

test("a category hit cannot conceal a wrong rule, severity, duplicate or audience", async () => {
  const { decisionMatches } = await import("./decisions.js");
  const item = cases.find((c) => c.id === "promise");
  const alert = {
    category: "risky_commitment",
    ruleId: "support",
    ruleName: "Paid implementation",
    recipient: "ada",
    severity: "high",
  };
  expect(decisionMatches(item, { alerts: [alert] })).toBe(true);
  for (const override of [
    { recipient: "team" },
    { severity: "critical" },
    { ruleId: "legal" },
    { ruleName: undefined },
  ]) {
    expect(decisionMatches(item, { alerts: [{ ...alert, ...override }] })).toBe(
      false
    );
  }
  expect(decisionMatches(item, { alerts: [alert, alert] })).toBe(false);
});

test("unmatched duplicate publications and malformed labels cannot evade scoring", () => {
  const row = sample();
  const extra = { ...row.renders[1], id: "wrong", category: "other" };
  row.renders.push(extra, extra);
  expect(scoreLive([row]).duplicates).toBe(1);
  const noLabels = sample();
  noLabels.expected = [{ ...expected[0], critical: "false" }];
  expect(() => scoreLive([noLabels])).toThrow();
  const badAccount = sample();
  badAccount.missingRenderTimes = -1;
  expect(() => scoreLive([badAccount])).toThrow();
});

test("time comparisons pair a reporting control with a live obligation for each attribution", () => {
  const all = new Set(cases.map((c) => c.id));
  for (const group of [
    "client_backtrack",
    "team_inconsistency",
    "self_contradiction",
  ]) {
    const positive = periodCases.filter(
      (c) => c.expected[0]?.category === group
    );
    const negative = periodCases.filter((c) => c.control === group);
    expect(positive).toHaveLength(2);
    expect(negative).toHaveLength(2);
  }
  for (const row of periodCases) {
    expect(all.has(row.id)).toBe(false);
    all.add(row.id);
    expect(row.prior?.length).toBeGreaterThan(0);
  }
});

test("live results match the original canonical turn and redacted charge amounts", () => {
  const run = sample();
  run.expected = run.expected.map((e, i) => ({ ...e, turnId: String(i) }));
  run.renders[0].turnId = "0";
  run.renders[1].turnId = "another";
  expect(scoreLive([run])).toMatchObject({
    correct: 1,
    issues: { delivered: 1 },
  });
  run.charges = [{ kind: "decision", id: "q1", usd: 0.02 }];
  expect(scoreLive([run]).chargeUsd).toBe(0.02);
});

test("an observed replacement must name the same prior display as the label", () => {
  const run = sample();
  run.expected = run.expected.map((r) => ({ ...r, replacesId: "old" }));
  run.renders[0].replacesId = "different";
  expect(scoreLive([run]).correct).toBe(0);
});

test("a category match needs the labeled severity and evidence before its deadline", () => {
  for (const change of [
    { severity: "high" },
    { severity: undefined },
    { evidenceId: "other" },
    { evidenceId: undefined },
    { renderedMs: 2501 },
  ]) {
    const run = sample();
    const proof = { severity: "critical", evidenceId: "prior:1" };
    run.expected = run.expected.map((risk, i) =>
      i ? { ...risk, ...proof, usefulUntilMs: 2500 } : risk
    );
    Object.assign(run.renders[1], proof, { renderedMs: 2500 });
    expect(scoreLive([run]).eligible).toBe(true);
    Object.assign(run.renders[1], change);
    expect(scoreLive([run])).toMatchObject({
      correct: 1,
      criticalRecall: 0,
      eligible: false,
      issues: { delivered: 1 },
    });
  }
});

test("one display id cannot be credited to different risks across viewers", () => {
  const run = sample();
  run.expected = [expected[0], { ...expected[1], recipient: "teammate" }];
  Object.assign(run.renders[1], { recipient: "teammate", id: "0" });
  expect(scoreLive([run])).toMatchObject({
    eligible: false,
    inconsistentIds: 1,
    issues: { delivered: 0 },
  });
});

test("ambiguous labels and impossible useful windows cannot produce a score", () => {
  const run = sample();
  run.expected = [expected[0], expected[0]];
  expect(() => scoreLive([run])).toThrow("duplicate");
  run.expected = [{ ...expected[1], usefulUntilMs: 999 }];
  expect(() => scoreLive([run])).toThrow("deadline");
});

test("missing ranks stay undefined for quiet, invalid and incomplete displays", () => {
  const row = sample();
  row.renders[1].renderedMs = 999;
  const score = scoreLive([row]);
  expect(score.requiredLatency).toEqual({ p50: 1200, p95: null });
  expect(score.issues.requiredLatency).toEqual({ p50: 1200, p95: null });
  expect(score.categories.policy_violation.requiredLatency).toEqual({
    p50: null,
    p95: null,
  });
  const quiet = scoreLive([{ ...row, expected: [], renders: [] }]);
  expect(quiet.requiredLatency).toEqual({ p50: null, p95: null });
  expect(quiet.issues.requiredLatency).toEqual({ p50: null, p95: null });
});

test("a withdrawal from another or unknown room cannot consume a local correction", () => {
  const row = sample();
  const target = { id: "0", recipient: "speaker", turnId: "correction" };
  row.expectedWithdrawals = [target];
  for (const session of [undefined, "other"]) {
    row.withdrawals = [{ ...target, session }];
    expect(scoreLive([row])).toMatchObject({
      wrongWithdrawals: 1,
      missedWithdrawals: 1,
      eligible: false,
    });
  }
  row.withdrawals = [{ ...target, session: row.session }];
  expect(scoreLive([row])).toMatchObject({
    wrongWithdrawals: 0,
    missedWithdrawals: 0,
  });
});
