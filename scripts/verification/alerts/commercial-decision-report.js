import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { frozenCases, order } from "./commercial-decisions.js";
import { refusals } from "./refusal-decisions.js";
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
// Sensitivity only. Speech confirmation and display were not replayed here.
// Each positive frozen case requires exactly one issue, including shared risks.
export function decisionBudget(rows, overheadMs) {
  const required = rows.filter(
    (r) => frozenCases.find((c) => c.id === r.id).expected.length
  );
  const correct = required.filter((r) => r.passed);
  return {
    overheadMs,
    required: required.length,
    correct: correct.length,
    withinMedianTarget: correct.filter((r) => r.ms + overheadMs <= 1500).length,
    underTailTarget: correct.filter((r) => r.ms + overheadMs < 2000).length,
    quiet: rows.length - required.length,
    correctQuiet: rows.filter((r) => r.passed).length - correct.length,
  };
}
function arm(rows) {
  const total = (k) => rows.reduce((s, r) => s + (r[k] ?? 0), 0);
  return {
    count: rows.length,
    firstKeys: rows.every((r) => Object.hasOwn(r, "order"))
      ? Object.fromEntries(
          ["kind", "comparison", "other"].map((k) => [
            k,
            rows.flatMap((r) => r.order ?? []).filter((v) => v === k).length,
          ])
        )
      : undefined,
    sensitivity: [400, 600, 800].map((ms) => decisionBudget(rows, ms)),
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

function checkMetrics(r, id, fixtures = frozenCases) {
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
    assert.equal(r.alerts, fixtures.find((c) => c.id === id).expected.length);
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
  const variants = ["brief", "compact", "categoryFirst"];
  const variant = variants.find((k) => Object.hasOwn(rows[0], k));
  assert(variant);
  for (const [i, r] of rows.entries()) {
    const { pair, id, compact } = order[i];
    assert.deepEqual(
      variants.filter((k) => Object.hasOwn(r, k)),
      [variant]
    );
    if (variant === "categoryFirst") {
      assert(
        r.order === null ||
          (Array.isArray(r.order) &&
            r.order.every((k) => ["kind", "comparison", "other"].includes(k)))
      );
      if (r.passed) {
        assert(r.order?.length >= r.alerts);
      }
    }
    assert.deepEqual([r.pair, r.id, r[variant]], [pair, id, compact]);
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
    baseline: arm(rows.filter((r) => !r[variant])),
    [variant]: arm(rows.filter((r) => r[variant])),
    matched: deltas.length,
    correctSingleCallDeltaMs: stats(deltas),
  };
}
export function summarizeRefusals(rows) {
  assert.equal(rows.length, refusals.length * 5);
  assert.match(rows[0].revision, revision);
  const inputs = new Map();
  const counts = {
    quiet: 0,
    correct: 0,
    misses: 0,
    wrong: 0,
    unexpected: 0,
    incomplete: 0,
  };
  const results = {};
  for (const [i, r] of rows.entries()) {
    const round = Math.floor(i / refusals.length) + 1;
    const item = (round % 2 ? refusals : refusals.toReversed())[
      i % refusals.length
    ];
    assert.equal(r.round, round);
    assert.equal(r.id, item.id);
    assert.equal(r.revision, rows[0].revision);
    assert.equal(r.specialized, false);
    assert.match(r.digest, digest);
    if (inputs.has(r.id)) {
      assert.equal(inputs.get(r.id), r.digest);
    }
    inputs.set(r.id, r.digest);
    checkMetrics(r, r.id, refusals);
    const outcome = refusalOutcome(item, r);
    counts[outcome]++;
    results[r.id] ??= [];
    results[r.id].push(outcome);
  }
  return {
    revision: rows[0].revision,
    releaseEvidence: false,
    ...counts,
    results,
    usd: Number(rows.reduce((n, r) => n + (r.usd ?? 0), 0).toFixed(8)),
    unmetered: rows.filter((r) => r.usd === null).length,
  };
}
function refusalOutcome(item, r) {
  if (r.failed) {
    return "incomplete";
  }
  if (!item.expected.length) {
    return r.passed ? "quiet" : "unexpected";
  }
  if (r.passed) {
    return "correct";
  }
  return r.alerts ? "wrong" : "misses";
}

if (import.meta.main) {
  const rows = readFileSync(process.argv[2], "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  console.log(
    JSON.stringify(
      process.argv.includes("--refusals")
        ? summarizeRefusals(rows)
        : summarize(rows),
      null,
      2
    )
  );
}
