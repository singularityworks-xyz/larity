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

test("frozen comparison rejects drift and counts all incomplete or unmetered calls", async () => {
  const { summarize } = await import("./commercial-decision-report.js");
  const rows = order.map((trial) => ({
    ...trial,
    revision: "f".repeat(40),
    model: "muse-ember-1.1",
    digest: "2".repeat(64),
    calls: 1,
    completed: 1,
    ms: 100,
    providerMs: 95,
    cpuMs: 3,
    input: 100,
    output: 20,
    usd: 0.000_014,
    failed: false,
    passed: true,
    alerts: frozenCases.find((c) => c.id === trial.id).expected.length,
    specialized: false,
  }));
  expect(summarize(rows).matched).toBe(40);
  const trial = rows.map(({ compact, ...row }) => ({
    ...row,
    categoryFirst: compact,
    order: row.alerts ? [compact ? "kind" : "comparison"] : [],
  }));
  expect(summarize(trial).categoryFirst.firstKeys).toEqual({
    kind: 25,
    comparison: 0,
    other: 0,
  });
  for (const patch of [
    { compact: false },
    { order: [] },
    { order: ["invalid"] },
  ]) {
    expect(() =>
      summarize([{ ...trial[0], ...patch }, ...trial.slice(1)])
    ).toThrow();
  }
  expect(() => summarize(rows.slice(1))).toThrow();
  const first = rows[0];
  for (const patch of [
    { digest: "3".repeat(64) },
    { compact: true },
    { specialized: true },
    { ms: 2 },
    { revision: "b".repeat(40) },
    { passed: true, failed: true },
    { usd: 0.1 },
  ]) {
    expect(() =>
      summarize([{ ...first, ...patch }, ...rows.slice(1)])
    ).toThrow();
  }
  Object.assign(first, {
    completed: 0,
    ms: 3501,
    providerMs: 0,
    input: 0,
    output: 0,
    passed: false,
    failed: true,
    usd: null,
    alerts: 0,
  });
  for (const row of rows) {
    if (row.compact) {
      row.ms += row.alerts ? 40 : -2;
    }
  }
  const report = summarize(rows);
  expect(report.requiredPairs).toEqual({
    total: 25,
    matched: 24,
    faster: 0,
    tied: 0,
    slower: 24,
    deltaMs: { min: 40, median: 40, p95: 40, max: 40 },
  });
  expect(report.quietPairs).toMatchObject({
    total: 15,
    matched: 15,
    faster: 15,
    deltaMs: { median: -2 },
  });
  expect(report.baseline.requiredMs.max).toBe(3501);
  expect(report.compact.requiredMs.median).toBe(140);
  expect(report.matched).toBe(39);
  expect(report.baseline).toMatchObject({
    passed: 39,
    failed: 1,
    unmetered: 1,
    ms: { max: 3501 },
  });
});

test("refusal audit separates omissions, wrong alerts and silent controls", async () => {
  const { refusals } = await import("./refusal-decisions.js");
  const { summarizeRefusals } = await import("./commercial-decision-report.js");
  const rows = Array.from({ length: 5 }, (_, i) =>
    (i % 2 ? refusals.toReversed() : refusals).map((c) => ({
      round: i + 1,
      id: c.id,
      revision: "a".repeat(40),
      digest: "1".repeat(64),
      calls: 1,
      completed: 1,
      ms: 100,
      providerMs: 95,
      cpuMs: 3,
      input: 100,
      output: 20,
      usd: 0.000_014,
      failed: false,
      passed: true,
      alerts: c.expected.length,
      specialized: false,
    }))
  ).flat();
  Object.assign(rows[1], { passed: false, alerts: 0 });
  Object.assign(rows[2], { passed: false, alerts: 1 });
  Object.assign(rows[0], { passed: false, alerts: 1 });
  expect(summarizeRefusals(rows)).toMatchObject({
    quiet: 24,
    correct: 13,
    misses: 1,
    wrong: 1,
    unexpected: 1,
  });
  rows[9].id = "unknown";
  expect(() => summarizeRefusals(rows)).toThrow();
});

test("brief reasoning trials cannot be mixed with shortened instructions", async () => {
  const { summarize } = await import("./commercial-decision-report.js");
  const rows = order.map(({ compact, ...trial }) => ({
    ...trial,
    brief: compact,
    revision: "e".repeat(40),
    model: "muse-ember-1.1",
    digest: "3".repeat(64),
    calls: 1,
    completed: 1,
    ms: 100,
    providerMs: 95,
    cpuMs: 1,
    input: 100,
    output: 20,
    usd: 0.000_014,
    failed: false,
    passed: false,
    alerts: 0,
    specialized: false,
  }));
  const result = summarize(rows);
  expect(result.brief.count).toBe(40);
  expect(result.compact).toBeUndefined();
  rows[1].compact = true;
  expect(() => summarize(rows)).toThrow();
});

test("decision budgets retain missed warnings and separate completed silence", async () => {
  const { decisionBudget } = await import("./commercial-decision-report.js");
  const rows = [
    { id: "direct", passed: true, ms: 900 },
    { id: "exclusive", passed: true, ms: 1399 },
    { id: "range", passed: true, ms: 1400 },
    { id: "clean", passed: false, ms: 100 },
    { id: "refusal", passed: false, ms: 200 },
    { id: "exception", passed: true, ms: 100 },
  ];
  expect(decisionBudget(rows, 600)).toEqual({
    overheadMs: 600,
    required: 4,
    correct: 3,
    withinMedianTarget: 1,
    underTailTarget: 2,
    quiet: 2,
    correctQuiet: 1,
  });
});

test("replay records only the first key of each returned risk, never arbitrary provider output", async () => {
  const { riskOrder } = await import("./commercial-decisions.js");
  expect(
    riskOrder('{"risks":[{"comparison":null},{"kind":"a"},{"private":"b"}]}')
  ).toEqual(["comparison", "kind", "other"]);
  expect(riskOrder('{"risks":[]}')).toEqual([]);
  expect(riskOrder("broken")).toBeNull();
});

test("non-decision budget keeps misses in the denominator and treats two seconds as late", async () => {
  const { overheadLimit } = await import("./commercial-decision-report.js");
  const rows = Array.from({ length: 20 }, (_, i) => ({
    id: "direct",
    ms: 1000 + i * 10,
    passed: true,
  }));
  rows.push({ id: "refusal", ms: 10, passed: true });
  rows[0].passed = false;
  expect(overheadLimit(rows)).toEqual({ medianMs: 400, tailMs: 809 });
  rows[1].passed = false;
  expect(overheadLimit(rows)).toEqual({ medianMs: 390, tailMs: null });
  expect(overheadLimit([{ id: "direct", ms: 2100, passed: true }])).toEqual({
    medianMs: -600,
    tailMs: -101,
  });
  expect(overheadLimit([])).toEqual({ medianMs: null, tailMs: null });
});

test("a model comparison requires matching evidence and separates unknown pricing from failure", async () => {
  const { summarize } = await import("./commercial-decision-report.js");
  const rows = order.map(({ compact, ...trial }) => ({
    ...trial,
    gemini: compact,
    revision: "f".repeat(40),
    model: compact ? "gemini-3.5-flash-lite" : "muse-ember-1.1",
    digest: "2".repeat(64),
    calls: 1,
    completed: 1,
    ms: compact ? 90 : 100,
    providerMs: 85,
    cpuMs: 3,
    input: 100,
    output: 20,
    usd: compact ? null : 0.000_014,
    failed: false,
    passed: true,
    alerts: frozenCases.find((c) => c.id === trial.id).expected.length,
    specialized: false,
  }));
  const result = summarize(rows);
  expect(result.matched).toBe(40);
  expect(result.gemini.usd).toBeNull();
  const general = rows.map(({ gemini, model, ...r }) => ({
    ...r,
    general: gemini,
    model: gemini ? "gpt-oss-120b" : model,
  }));
  expect(summarize(general).general.usd).toBeNull();
  expect(summarize(general).requiredPairs.matched).toBe(25);
  for (const patch of [
    { model: "muse-ember-1.1" },
    { usd: rows[0].usd },
    { gemini: true },
  ]) {
    const wrong = structuredClone(general);
    Object.assign(wrong[1], patch);
    expect(() => summarize(wrong)).toThrow();
  }
  expect(result.requiredPairs.deltaMs.median).toBe(-10);
  for (const patch of [
    { model: rows[0].model },
    { digest: "a".repeat(64) },
    { usd: rows[0].usd },
  ]) {
    const changed = structuredClone(rows);
    Object.assign(changed[1], patch);
    expect(() => summarize(changed)).toThrow();
  }
  Object.assign(rows[1], {
    passed: false,
    failed: true,
    completed: 0,
    input: 0,
    output: 0,
    alerts: 0,
  });
  expect(summarize(rows).matched).toBe(39);
});

test("provider errors retain a status class without exposing response bodies", async () => {
  const { failureClass } = await import("./commercial-decisions.js");
  expect(failureClass({ status: 429, message: "private" }, false)).toBe(
    "http_429"
  );
  expect(failureClass({ status: 400, message: "private" }, false)).toBe(
    "http_400"
  );
  expect(failureClass({ status: 400, message: "private" }, true)).toBe(
    "aborted"
  );
  expect(failureClass({ status: "private" }, false)).toBe("unknown");
});

test("the General Compute replay keeps paired evidence, validation schema and token cap", async () => {
  const { generalRequest } = await import("./decision-general.js");
  const { emberRequest } = await import(
    "../../../packages/meeting-mode/src/analysis/live/decision-provider"
  );
  const { model, reasoning_effort, max_completion_tokens, ...rest } =
    emberRequest("fixture", true, true, false, false);
  expect(model).toBe("muse-ember-1.1");
  expect(reasoning_effort).toBe("minimal");
  expect(generalRequest("fixture")).toEqual({
    ...rest,
    model: "gpt-oss-120b",
    reasoning_effort: "low",
    max_tokens: max_completion_tokens,
  });
});

test("the comparison stops on access denial or an unusable challenger preflight", async () => {
  const { stopComparison } = await import("./commercial-decisions.js");
  const first = order[1];
  const later = order[3];
  const valid = { completed: 1, passed: true, input: 1700, output: 100 };
  expect(stopComparison("general", first, valid)).toBe(false);
  for (const patch of [
    { completed: 0 },
    { output: 0 },
    { input: 0 },
    { failed: true },
  ]) {
    expect(stopComparison("general", first, { ...valid, ...patch })).toBe(true);
  }
  for (const failure of ["http_401", "http_403"]) {
    expect(stopComparison("general", later, { failure })).toBe(true);
    expect(stopComparison("general", order[0], { failure })).toBe(true);
  }
  expect(stopComparison("general", later, { ...valid, passed: false })).toBe(
    false
  );
});
