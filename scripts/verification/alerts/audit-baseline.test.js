import { expect, test } from "bun:test";
import sales from "../../../.audit/alerts/client-sales-review.json";
import reviewed from "../../../.audit/alerts/five-meetings-review.json";
import { auditBaseline } from "./audit-baseline.js";
import { frozenMeeting } from "./frozen-meetings.js";

const runs = { ...reviewed.runs, sales };
test("reproduce six reviewed meetings from issue rows without trusting aggregate scores", () => {
  const report = auditBaseline(runs);
  expect(report.total.generated).toEqual({
    correct: 3,
    partial: 8,
    unsupported: 11,
    total: 22,
    precision: 3 / 22,
  });
  expect(report.total.individuallyRendered).toMatchObject({
    correct: 2,
    total: 19,
  });
  expect(report.total.completeLive.total).toBe(18);
  expect(report.meetings.iw.generated.precision).toBeNull();
  expect(report.meetings.Lj.individuallyRendered.correct).toBe(0);
  expect(report.categories.self_contradiction.generated).toMatchObject({
    correct: 0,
    partial: 3,
    unsupported: 10,
  });
  expect(JSON.stringify(report)).not.toContain(sales.issues[0].review);
});
test("a different corpus, unreviewed verdict, missing display or repeated issue fails closed", () => {
  expect(() => frozenMeeting("constructor")).toThrow();
  expect(() => auditBaseline(reviewed.runs)).toThrow();
  for (const corrupt of [
    (r) => {
      r.gu.digest = r.iw.digest;
    },
    (r) => {
      r.sales.issues[0].verdict = "unknown";
    },
    (r) => {
      r.Lj.issues[0].displayMs = [];
    },
    (r) => {
      r.Lj.issues[1].number = 1;
    },
  ]) {
    const copy = structuredClone(runs);
    corrupt(copy);
    expect(() => auditBaseline(copy)).toThrow();
  }
});
