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
const requiredIds = new Set(
  frozenCases.filter((c) => c.expected.length).map((c) => c.id)
);
function pairStats(pairs) {
  const matched = pairs.filter(Number.isFinite);
  return {
    total: pairs.length,
    matched: matched.length,
    faster: matched.filter((ms) => ms < 0).length,
    tied: matched.filter((ms) => ms === 0).length,
    slower: matched.filter((ms) => ms > 0).length,
    deltaMs: stats(matched),
  };
}
// Maximum constant whole-ms overhead for the required fraction of all
// positive cases to be correct and timely. Negative means inference alone
// exceeds the budget. Missing ranks cannot be rescued by faster transport.
export function overheadLimit(rows) {
  const required = rows.filter((r) => requiredIds.has(r.id));
  const times = required
    .filter((r) => r.passed)
    .map((r) => r.ms)
    .sort((a, b) => a - b);
  function limit(p, deadline) {
    const time = times[Math.ceil(required.length * p) - 1];
    return time === undefined ? null : deadline - time;
  }
  return { medianMs: limit(0.5, 1500), tailMs: limit(0.95, 1999) };
}
// Sensitivity only. Speech confirmation and display were not replayed here.
// Each positive frozen case requires exactly one issue, including shared risks.
export function decisionBudget(rows, overheadMs) {
  const required = rows.filter((r) => requiredIds.has(r.id));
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
const streamTimes = [
  "headersMs",
  "firstChunkMs",
  "firstContentMs",
  "lastContentMs",
  "stopMs",
  "doneMs",
];
function checkStream(row) {
  if (!(row.streamed && row.completed)) {
    assert.equal(row.stream, undefined);
    return;
  }
  assert.equal(row.calls, 1);
  const { stream } = row;
  assert.deepEqual(
    Object.keys(stream).sort(),
    [...streamTimes, "parts"].sort()
  );
  assert(Number.isSafeInteger(stream.parts) && stream.parts > 0);
  let last = 0;
  for (const key of streamTimes) {
    assert(Number.isSafeInteger(stream[key]) && stream[key] >= last);
    last = stream[key];
  }
  assert(last <= row.providerMs + 1);
}
function content(rows, required) {
  const observations = rows
    .filter((r) => requiredIds.has(r.id) === required && r.stream)
    .map((r) => r.stream);
  return {
    count: observations.length,
    ...Object.fromEntries(
      [...streamTimes, "parts"].map((key) => [
        key,
        stats(observations.map((s) => s[key])),
      ])
    ),
    afterContentMs: stats(observations.map((s) => s.doneMs - s.firstContentMs)),
    contentSpanMs: stats(
      observations.map((s) => s.lastContentMs - s.firstContentMs)
    ),
  };
}
function unpriced(r) {
  return r.gemini || r.general;
}
function modelFor(r) {
  if (r.general) {
    return "gpt-oss-120b";
  }
  return r.gemini ? "gemini-3.5-flash-lite" : "muse-ember-1.1";
}
function arm(rows) {
  const total = (k) => rows.reduce((s, r) => s + (r[k] ?? 0), 0);
  return {
    count: rows.length,
    content: rows[0]?.streamed
      ? { required: content(rows, true), quiet: content(rows, false) }
      : undefined,
    firstKeys: rows.every((r) => Object.hasOwn(r, "order"))
      ? Object.fromEntries(
          ["kind", "comparison", "other"].map((k) => [
            k,
            rows.flatMap((r) => r.order ?? []).filter((v) => v === k).length,
          ])
        )
      : undefined,
    overheadLimit: overheadLimit(rows),
    sensitivity: [400, 600, 800].map((ms) => decisionBudget(rows, ms)),
    passed: total("passed"),
    failed: total("failed"),
    calls: total("calls"),
    completed: total("completed"),
    unmetered: rows.filter((r) => r.usd === null).length,
    ms: stats(rows.map((r) => r.ms)),
    requiredMs: stats(
      rows.filter((r) => requiredIds.has(r.id)).map((r) => r.ms)
    ),
    providerMs: stats(
      rows.filter((r) => r.completed === 1).map((r) => r.providerMs)
    ),
    cpuMs: total("cpuMs"),
    input: total("input"),
    output: total("output"),
    usd: unpriced(rows[0]) ? null : Number(total("usd").toFixed(8)),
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
    !unpriced(r) && r.completed === r.calls && r.input && r.output
      ? emberUsd(r.input, r.output)
      : null
  );
}
function checkOrder(variant, r) {
  if (variant !== "categoryFirst") {
    return;
  }
  assert(
    r.order === null ||
      (Array.isArray(r.order) &&
        r.order.every((k) => ["kind", "comparison", "other"].includes(k)))
  );
  if (r.passed) {
    assert(r.order?.length >= r.alerts);
  }
}
export function summarize(rows) {
  assert.equal(rows.length, order.length);
  assert.match(rows[0].revision, revision);
  const inputs = new Map();
  const required = [];
  const quiet = [];
  const variants = [
    "general",
    "sparse",
    "brief",
    "compact",
    "categoryFirst",
    "streamed",
    "gemini",
  ];
  const variant = variants.find((k) => Object.hasOwn(rows[0], k));
  assert(variant);
  for (const [i, r] of rows.entries()) {
    const { pair, id, compact } = order[i];
    assert.deepEqual(
      variants.filter((k) => Object.hasOwn(r, k)),
      [variant]
    );
    checkOrder(variant, r);
    checkStream(r);
    assert.deepEqual([r.pair, r.id, r[variant]], [pair, id, compact]);
    assert.equal(r.revision, rows[0].revision);
    assert.equal(r.model, modelFor(r));
    assert.equal(r.specialized, false);
    assert.match(r.digest, digest);
    if (inputs.has(id)) {
      assert.equal(r.digest, inputs.get(id));
    }
    inputs.set(id, r.digest);
    checkMetrics(r, id);
    if (i % 2) {
      const previous = rows[i - 1];
      const matched = [previous, r].every(
        (t) =>
          t.passed &&
          t.calls === 1 &&
          t.completed === 1 &&
          (t.usd !== null || (unpriced(t) && t.input > 0 && t.output > 0))
      );
      const delta = compact ? r.ms - previous.ms : previous.ms - r.ms;
      const group = requiredIds.has(id) ? required : quiet;
      group.push(matched ? delta : null);
    }
  }
  const all = pairStats([...required, ...quiet]);
  return {
    revision: rows[0].revision,
    releaseEvidence: false,
    baseline: arm(rows.filter((r) => !r[variant])),
    [variant]: arm(rows.filter((r) => r[variant])),
    requiredPairs: pairStats(required),
    quietPairs: pairStats(quiet),
    matched: all.matched,
    correctSingleCallDeltaMs: all.deltaMs,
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
