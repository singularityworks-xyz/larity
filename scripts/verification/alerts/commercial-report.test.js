import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { summarizeSeries } from "./commercial-report.js";

function sample() {
  const [experimental, control] = JSON.parse(
    readFileSync(
      new URL("../../../.audit/alerts/commercial-218442a.json", import.meta.url)
    )
  );
  return Array.from({ length: 10 }, (_, i) => {
    const t = structuredClone(i % 2 ? experimental : control);
    for (const c of t.cases) {
      c.cueFlushes = Number(t.arm === "commercial" && c.id === "exclusive");
      c.resumed = Number(t.arm === "commercial" && c.id === "repair");
    }
    return { ...t, ordinal: i + 1, wall: 36, user: 0.3, system: 0.2 };
  });
}
test("pair like cases and retain dropped and early observations in every denominator", () => {
  const rows = sample();
  const result = summarizeSeries(rows);
  expect(result.releaseEvidence).toBe(false);
  expect(result.control.usable).toBe(30);
  expect(result.commercial.usable).toBe(35);
  expect(result.cases.repair.control.early).toBe(5);
  expect(result.cases.repair.commercial.resumed).toBe(5);
  expect(result.cases.repair.savedMs).toBeNull();
  expect(result.cases.exclusive.commercial.cueFlushes).toBe(5);
  expect(result.cases.exclusive.savedMs.median).toBe(1766);
  expect(result.cases.clean.savedMs).toBeNull();
});
test("keep historical 180 ms runs separate from the 200 ms series", () => {
  const rows = sample();
  for (const row of rows) {
    row.options.endpointing = "200";
  }
  expect(summarizeSeries(rows).releaseEvidence).toBe(false);
  rows[1].options.endpointing = "180";
  expect(() => summarizeSeries(rows)).toThrow();
});
test("reject config drift, missing arms, impossible timings and counterfeit work", () => {
  for (const change of [
    (rows) => rows.pop(),
    (rows) => rows.reverse(),
    (rows) => {
      rows[3].arm = "control";
    },
    (rows) => {
      rows[1].options.endpointing = "450";
    },
    (rows) => {
      rows[0].revision = "0".repeat(40);
    },
    (rows) => {
      rows[1].cases.pop();
    },
    (rows) => {
      rows[0].cases[5].usable = true;
    },
    (rows) => {
      rows[1].cases[2].cueFlushes = 0;
    },
    (rows) => {
      rows[0].cases[1].turnMs = -1;
    },
    (rows) => {
      rows[0].cases[0].turnMs = 1;
    },
    (rows) => {
      rows[1].cases[3].providerWords = false;
    },
    (rows) => {
      rows[0].wall = 7;
    },
  ]) {
    const rows = sample();
    change(rows);
    expect(() => summarizeSeries(rows)).toThrow();
  }
});
test("unmatched or intermittent work never earns a five-pair speed comparison", () => {
  const rows = sample();
  rows[3].cases[2].cueFlushes = 0;
  rows[3].counters["stt.cue_buffered_final_total"] = 0;
  rows[3].counters["stt.commercial_buffered_total"] = 0;
  expect(summarizeSeries(rows).cases.exclusive.savedMs).toBeNull();
  rows[0].errors = 1;
  expect(summarizeSeries(rows).control.errors).toBe(1);
});

test("the timing comparison identifies overlap and does not pick a winner from ordinary spread", () => {
  const rows = sample();
  rows[1].cases[2].turnMs = 2200;
  expect(summarizeSeries(rows).cases.exclusive.separated).toBe(false);
  for (const row of rows) {
    row.options.channels = "2";
  }
  expect(() => summarizeSeries(rows)).toThrow();
});
test("a failed speech request invalidates performance even when the rows look complete", () => {
  const rows = sample();
  rows[1].counters["stt.cue_finalize_failed_total"] = 1;
  const r = summarizeSeries(rows);
  expect(r.commercial.faultyRuns).toBe(1);
  expect(r.cases.exclusive.savedMs).toBeNull();
});

test("only an alternating amount series with observed silence credit can claim a timing difference", async () => {
  const { amountDigest } = await import("./commercial-replay");
  const rows = sample().map((r, i) => {
    const commercial = [1, 2].includes(i % 4);
    const cases = ["amount", "revised", "conditional"].map((id, j) => ({
      id,
      continued: j > 0,
      turns: 1,
      finals: 1,
      cueFlushes: 0,
      resumed: 0,
      early: false,
      words: true,
      providerWords: true,
      drained: false,
      usable: true,
      split: false,
      finalMs: 650,
      turnMs: j === 0 ? 2000 : 655,
      ...(commercial && j === 0 ? { credited: true, turnMs: 1700 } : {}),
    }));
    return {
      ...r,
      arm: commercial ? "commercial" : "control",
      cases,
      counters: {},
      seconds: 17.664,
      digest: amountDigest,
      estimatedUsd: 0.002_001_92,
    };
  });
  const report = summarizeSeries(rows);
  expect(report.cases.amount.savedMs.median).toBe(300);
  expect(report.cases.revised.savedMs).toBeNull();
  expect(report.commercial.credited).toBe(5);
  const missing = structuredClone(rows);
  missing[2].cases[0].credited = undefined;
  expect(summarizeSeries(missing).cases.amount.savedMs).toBeNull();
  for (const change of [
    (a) => {
      a[2].arm = "control";
    },
    (a) => {
      a[2].cases[0].turnMs = 900;
    },
    (a) => {
      a[0].cases[0].credited = true;
    },
    (a) => {
      a[3].digest = "f".repeat(64);
    },
    (a) => {
      a[1].cases[1].credited = true;
    },
  ]) {
    const broken = structuredClone(rows);
    change(broken);
    expect(() => summarizeSeries(broken)).toThrow();
  }
});

test("new promise runs alternate pair order while archived controls stay in their recorded order", () => {
  const rows = sample();
  for (const i of [2, 6]) {
    [rows[i], rows[i + 1]] = [rows[i + 1], rows[i]];
  }
  for (const [i, row] of rows.entries()) {
    row.ordinal = i + 1;
    row.alternating = true;
  }
  expect(summarizeSeries(rows).cases.exclusive.savedMs.n).toBe(5);
  rows[2].alternating = undefined;
  expect(() => summarizeSeries(rows)).toThrow();
});
