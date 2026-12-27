import { expect, test } from "bun:test";
import { cases, rules } from "./english.js";
import { speechReport } from "./speech-report.js";

function sample() {
  const report = {
    mode: "grouped",
    language: "en",
    reference: "test",
    sentMs: 100_000,
    frames: 3125,
    counters: {},
    integrity: { durable: true, recorded: true, isolated: true },
    cases: [],
    turns: [],
    traces: [],
    events: [],
    faults: [],
  };
  for (const [index, c] of cases.slice(0, 10).entries()) {
    const startMs = index * 10_000 + 2000,
      endMs = startMs + 4000;
    report.cases.push({ id: c.id, startMs, endMs, lastFrameMs: endMs + 100 });
    report.turns.push({
      uid: c.id,
      startMs: startMs - 1500,
      durationMs: 5500,
      state: "complete",
    });
    report.traces.push({ uid: c.id });
    for (const risk of c.expected) {
      const rule = rules.find((r) => r.id === risk.ruleId);
      for (const viewer of risk.recipient === "team"
        ? ["speaker", "teammate"]
        : ["speaker"]) {
        report.events.push({
          id: c.id,
          uid: c.id,
          viewer,
          category: risk.category,
          rule: rule?.name,
          ruleId: risk.ruleId,
          scope: rule && (risk.ruleId === "legal" ? "client" : "organization"),
          configured: rule?.severity,
          severity: rule ? "critical" : "high",
          type: "alert",
          renderMs: endMs + 1000,
          at: endMs + 950,
        });
      }
    }
  }
  return report;
}
test("a shared event uses separate display times, late and recovered alerts are counted apart from server delivery", () => {
  const row = sample();
  expect(speechReport([row]).live).toMatchObject({
    expected: 7,
    correct: 7,
    p95: 1000,
    missingRenderTimes: 0,
  });
  row.events[0].renderMs = undefined;
  row.events[1].renderMs += 1010;
  row.events[2].recovered = true;
  row.events[3].renderMs -= 1500;
  expect(speechReport([row]).live).toMatchObject({
    correct: 4,
    missingRenderTimes: 1,
    late: 1,
    early: 1,
    recovered: 1,
    eligible: false,
  });
});
test("receipts must originate from the actual source turn and preserve the rule, even when another scenario had the same category", () => {
  const row = sample();
  row.events[1].uid = "approved";
  row.events[2].ruleId = "unknown";
  row.events[3].scope = "client";
  row.events[4].configured = "INFO";
  row.events[5].wrongRecipient = true;
  row.turns[0].state = "pending";
  row.events.push({
    type: "alert_retracted",
    id: "nonexistent",
    viewer: "teammate",
  });
  const result = speechReport([row]);
  expect(result.live).toMatchObject({
    correct: 2,
    unaccounted: 1,
    wrongWithdrawals: 1,
    eligible: false,
  });
  expect(result.categoryOnly.correct).toBe(5);
  expect(result.routingErrors).toBe(1);
  expect(result.releaseEvidence).toBe(false);
  row.cases.pop();
  expect(() => speechReport([row])).toThrow();
});

test("every audience must see the same risk before it counts as one fully displayed issue", () => {
  const report = sample();
  report.events[1].renderMs += 1300;
  report.events[3].renderMs = undefined;
  report.events[6].ruleId = undefined;
  expect(speechReport([report]).issues).toEqual({
    expected: 4,
    delivered: 2,
    underTwoSeconds: 1,
    p50: 1000,
    p95: 2300,
  });
  expect(speechReport([report]).categoryOnly.issues).toMatchObject({
    expected: 4,
    delivered: 3,
    underTwoSeconds: 2,
  });
});
test("an early, replayed or cross-session display earns no end-to-end credit", () => {
  const report = sample();
  report.events[1].renderMs -= 1500;
  report.events[4].recovered = true;
  report.events[6].wrongSession = true;
  expect(speechReport([report]).issues).toMatchObject({
    expected: 4,
    delivered: 1,
    underTwoSeconds: 1,
  });
});
test("mixed endpoint or channel settings cannot be reported as a single experiment", () => {
  const row = sample();
  expect(() => speechReport([row, { ...row, cueEndpoints: true }])).toThrow();
  expect(() => speechReport([row, { ...row, channel: 1 }])).toThrow();
});

test("two viewers with different publication IDs cannot complete a shared alert", () => {
  const row = sample();
  row.events[1].id = "detached";
  expect(speechReport([row]).live.eligible).toBe(false);
  expect(speechReport([row]).issues).toMatchObject({
    expected: 4,
    delivered: 3,
    underTwoSeconds: 3,
  });
});

test("a replay isolates embedding outage measurements and never accepts them for provider sign-off", () => {
  const live = { ...sample(), embeddingMode: "provider" };
  const outage = { ...sample(), embeddingMode: "outage", failedEmbeddings: 7 };
  expect(() => speechReport([live, outage])).toThrow();
  expect(speechReport([outage])).toMatchObject({
    embeddingMode: "outage",
    runs: [{ failedEmbeddings: 7 }],
    releaseEvidence: false,
  });
});
