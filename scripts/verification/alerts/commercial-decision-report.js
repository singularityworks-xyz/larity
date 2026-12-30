import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { frozenCases, order } from "./commercial-decisions.js";
import { emberUsd } from "./usage.js";

const revision = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
function stats(values) {
  if (!values.length) {
    return null;
  }
  const v = values.toSorted((a, b) => a - b);
  const n = v.length;
  return {
    min: v[0],
    median: (v[Math.floor((n - 1) / 2)] + v[Math.floor(n / 2)]) / 2,
    p95: v[Math.ceil(n * 0.95) - 1],
    max: v.at(-1),
  };
}
function arm(rows) {
  const total = (k) => rows.reduce((s, r) => s + (r[k] ?? 0), 0);
  return {
    count: rows.length,
    passed: total("passed"),
    failed: total("failed"),
    calls: total("calls"),
    completed: total("completed"),
    unmetered: rows.filter((r) => r.usd === null).length,
    ms: stats(rows.map((r) => r.ms)),
    providerMs: stats(
      rows.filter((r) => r.completed === 1).map((r) => r.providerMs)
    ),
    cpuMs: total("cpuMs"),
    input: total("input"),
    output: total("output"),
    usd: Number(total("usd").toFixed(8)),
    perCase: Object.fromEntries(
      frozenCases.map(({ id }) => {
        const selected = rows.filter((r) => r.id === id);
        return [
          id,
          {
            passed: selected.filter((r) => r.passed).length,
            incomplete: selected.filter((r) => r.failed).length,
            alerts: selected.reduce((n, r) => n + r.alerts, 0),
            ms: stats(selected.map((r) => r.ms)),
          },
        ];
      })
    ),
  };
}

function checkMetrics(r, id) {
  for (const k of [
    "calls",
    "completed",
    "ms",
    "providerMs",
    "cpuMs",
    "input",
    "output",
    "alerts",
  ]) {
    assert(Number.isSafeInteger(r[k]) && r[k] >= 0);
  }
  assert(r.calls > 0 && r.completed <= r.calls && r.ms + 2 >= r.providerMs);
  assert.equal(typeof r.passed, "boolean");
  assert.equal(typeof r.failed, "boolean");
  if (r.passed) {
    assert.equal(r.failed, false);
    assert.equal(
      r.alerts,
      frozenCases.find((c) => c.id === id).expected.length
    );
  }
  assert.equal(
    r.usd,
    r.completed === r.calls && r.input && r.output
      ? emberUsd(r.input, r.output)
      : null
  );
}
export function summarize(rows) {
  assert.equal(rows.length, order.length);
  assert.match(rows[0].revision, revision);
  const inputs = new Map();
  const deltas = [];
  for (const [i, r] of rows.entries()) {
    const { pair, id, compact } = order[i];
    assert.deepEqual([r.pair, r.id, r.compact], [pair, id, compact]);
    assert.equal(r.revision, rows[0].revision);
    assert.equal(r.model, "muse-ember-1.1");
    assert.equal(r.specialized, false);
    assert.match(r.digest, digest);
    if (inputs.has(id)) {
      assert.equal(r.digest, inputs.get(id));
    }
    inputs.set(id, r.digest);
    checkMetrics(r, id);
    if (i % 2) {
      const previous = rows[i - 1];
      if (
        [previous, r].every((t) => t.passed && t.calls === 1 && t.usd !== null)
      ) {
        deltas.push(compact ? r.ms - previous.ms : previous.ms - r.ms);
      }
    }
  }
  return {
    revision: rows[0].revision,
    releaseEvidence: false,
    baseline: arm(rows.filter((r) => !r.compact)),
    compact: arm(rows.filter((r) => r.compact)),
    matched: deltas.length,
    correctSingleCallDeltaMs: stats(deltas),
  };
}
if (import.meta.main) {
  const rows = readFileSync(process.argv[2], "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  console.log(JSON.stringify(summarize(rows), null, 2));
}
