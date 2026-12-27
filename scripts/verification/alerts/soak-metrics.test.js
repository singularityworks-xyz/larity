import { expect, test } from "bun:test";
import { summarize, turnsAt } from "./soak-metrics.js";

test("uninterrupted rates include exactly 3600 and 1800 turns an hour", () => {
  const hour = (id) =>
    Array.from({ length: 3600 }, (_, t) => turnsAt(id, t)).reduce(
      (a, b) => a + b
    );
  expect(hour(0)).toBe(3600);
  expect(hour(1)).toBe(1800);
  expect(hour(3)).toBeGreaterThan(3600);
});

test("delayed recoveries, missing displays and dropped work cannot inflate live success", () => {
  const reports = [
    {
      second: 1,
      state: "complete",
      expected: true,
      displayMs: 1200,
      sentMs: 1180,
    },
    {
      second: 2,
      state: "recovered",
      expected: true,
      displayMs: 1350,
      sentMs: 1290,
      recovered: true,
    },
    { second: 4, state: "complete", expected: true, sentMs: 2050 },
    { second: 5, state: "pending", expected: true },
    { second: 8, state: "complete", expected: false },
  ];
  const row = summarize(reports, true);
  expect(row).toMatchObject({
    turns: 5,
    unaccounted: 1,
    expected: 4,
    live: 2,
    recovered: 1,
    missing: 1,
    displayedLive: 1,
    liveUnder2s: 1,
    livePublishedUnder2s: 1,
    allPublishMs: { median: 1290, p95: 2050 },
    liveDisplayMs: { p95: 1200 },
    livePublishMs: { p95: 2050 },
  });
});

test("keep the full denominator for server timeliness without a renderer", () => {
  const row = summarize(
    [-2, 0, 1999, 2000, 3000].map((sentMs) => ({
      state: "complete",
      expected: true,
      sentMs,
    }))
  );
  expect(row.livePublishedUnder2s).toBe(2);
  expect(row.liveUnder2s).toBeNull();
});
