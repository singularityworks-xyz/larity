import { expect, test } from "bun:test";
import {
  recordInvocation,
  sampleMemory,
  summarize,
  turnsAt,
} from "./soak-metrics.js";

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

test("live scheduler and model timings have independent denominators and keep the original wait", () => {
  const rows = [
    {
      schedulerWaitMs: 0,
      firstModelInvokeMs: 5,
      queueWaitMs: 6,
      state: "complete",
    },
    {
      schedulerWaitMs: 2,
      firstModelInvokeMs: 9,
      queueWaitMs: 11,
      state: "complete",
    },
    { firstModelInvokeMs: 710, queueWaitMs: 712, state: "recovered" },
    { state: "filtered" },
  ];
  expect(summarize(rows)).toMatchObject({
    schedulerSamples: 2,
    firstModelSamples: 3,
    schedulerWaitMs: { median: 0, p95: 2, max: 2 },
    firstModelInvokeMs: { median: 9, p95: 710, max: 710 },
    queueWaitMs: { median: 11, p95: 712, max: 712 },
  });
  expect(summarize([rows[2]])).toMatchObject({
    schedulerSamples: 0,
    schedulerWaitMs: null,
  });
});

test("retries never replace either first model timestamp", () => {
  const row = { at: 70, attempts: 0 };
  recordInvocation(row, 88, 90);
  recordInvocation(row, 900, 912);
  expect(row).toEqual({
    at: 70,
    attempts: 2,
    firstModelInvokeMs: 18,
    queueWaitMs: 20,
  });
});
test("timed samples expose process counters only and boundary samples keep the JSC heap measurement", () => {
  const sample = sampleMemory();
  expect(sample.rss).toBeGreaterThan(0);
  expect(sample.heapUsedBytes).toBeGreaterThan(0);
  expect(sample.jsBytes).toBeUndefined();
  expect(sampleMemory(() => 12_345).jsBytes).toBe(12_345);
});

test("a recovered checkpoint stays out of live totals if the packet marker is absent", () => {
  const row = { expected: true, sentMs: 900, displayMs: 930 };
  const totals = summarize([{ ...row, state: "recovered" }], true);
  expect(totals).toMatchObject({
    live: 0,
    recovered: 1,
    liveUnder2s: 0,
    livePublishedUnder2s: 0,
    liveDisplayMs: null,
    livePublishMs: null,
  });
});

test("impossible publication and display clocks cannot earn timing credit", () => {
  const row = { state: "complete", expected: true };
  const totals = summarize(
    [
      { ...row, sentMs: -1, displayMs: 1 },
      { ...row, sentMs: 2200, displayMs: 500 },
      { ...row, sentMs: 1200, displayMs: 1250 },
    ],
    true
  );
  expect(totals).toMatchObject({
    live: 2,
    displayedLive: 1,
    liveUnder2s: 1,
    missing: 1,
    liveDisplayMs: { median: 1250 },
    livePublishMs: { median: 1200 },
  });
});
