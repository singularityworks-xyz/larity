import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { amountDigest, amountScripts, digest } from "./commercial-replay.js";
import { costEstimate } from "./usage.js";

const names = [
  "direct",
  "exception",
  "exclusive",
  "refusal",
  "range",
  "repair",
  "clean",
];
const commit = /^[a-f0-9]{40}$/u;
function stats(values) {
  if (!values.length) {
    return null;
  }
  const sorted = values.toSorted((a, b) => a - b);
  const n = sorted.length;
  const median =
    (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
  return {
    n,
    min: sorted[0],
    median,
    p95: sorted[Math.ceil(n * 0.95) - 1],
    max: sorted.at(-1),
  };
}
function count(n) {
  assert(Number.isSafeInteger(n) && n >= 0);
}
function total(list, key) {
  return list.reduce((sum, r) => sum + Number(r[key]), 0);
}

function checkCase(c, index, amounts, arm) {
  assert.equal(c.id, amounts ? amountScripts[index][0] : names[index]);
  assert.equal(
    c.continued,
    amounts
      ? amountScripts[index].length > 2
      : ["exception", "repair"].includes(c.id)
  );
  if (c.credited !== undefined) {
    assert.equal(c.credited, true);
    assert(amounts && c.id === "amount" && arm === "commercial");
    if (c.usable) {
      assert(c.turnMs >= 1350);
    }
  }
  for (const n of [c.turns, c.finals, c.cueFlushes, c.resumed]) {
    count(n);
  }
  assert(c.cueFlushes <= c.finals && c.resumed <= c.finals);
  for (const flag of [c.early, c.words, c.providerWords, c.drained, c.usable]) {
    assert.equal(typeof flag, "boolean");
  }
  assert.equal(c.split, c.turns > 1);
  assert(
    !c.usable ||
      (c.finals > 0 &&
        c.turns === 1 &&
        c.words &&
        c.providerWords &&
        !c.drained &&
        !c.early)
  );
  if (c.usable) {
    count(c.finalMs);
    count(c.turnMs);
    assert(c.turnMs >= c.finalMs);
  } else {
    assert(c.finalMs === undefined && c.turnMs === undefined);
  }
}

function expectedArm(i, alternating) {
  const candidate = alternating ? [1, 2].includes(i % 4) : i % 2 === 1;
  return candidate ? "commercial" : "control";
}
function validate(r, i, first) {
  const amounts = first.digest === amountDigest;
  assert.equal(r.ordinal, i + 1);
  assert.equal(r.alternating, first.alternating);
  assert(r.alternating === true || r.alternating === undefined);
  assert.equal(r.arm, expectedArm(i, amounts || first.alternating));
  assert.equal(r.releaseEvidence, false);
  assert.equal(r.digest, amounts ? amountDigest : digest);
  assert(commit.test(r.revision) && r.revision === first.revision);
  assert.deepEqual(r.options, first.options);
  assert.equal(r.seconds, amounts ? 17.664 : 34.816);
  assert.equal(
    r.estimatedUsd,
    costEstimate({ seconds: r.seconds, language: "en", counters: {} })
      .transcriptionUsd / 2
  );
  for (const n of [
    r.partials,
    r.errors,
    r.unassigned,
    r.maxLagMs,
    ...Object.values(r.counters),
  ]) {
    count(n);
  }
  for (const n of [r.wall, r.user, r.system]) {
    assert(Number.isFinite(n) && n >= 0);
  }
  assert(r.wall >= r.seconds);
  assert.equal(r.cases.length, amounts ? amountScripts.length : names.length);
  for (const [j, c] of r.cases.entries()) {
    checkCase(c, j, amounts, r.arm);
  }
  const flushes = total(r.cases, "cueFlushes"),
    resumed = total(r.cases, "resumed");
  assert.equal(flushes, r.counters["stt.cue_buffered_final_total"] ?? 0);
  assert.equal(flushes, r.counters["stt.commercial_buffered_total"] ?? 0);
  assert.equal(resumed, r.counters["stt.commercial_resumed_total"] ?? 0);
  if (!amounts && r.arm === "control") {
    assert.equal(
      flushes + resumed + (r.counters["stt.cue_finalize_sent_total"] ?? 0),
      0
    );
  }
}

function broken(r) {
  return (
    r.errors > 0 ||
    r.unassigned > 0 ||
    r.maxLagMs >= 32 ||
    !r.partials ||
    [
      "stt.cue_finalize_failed_total",
      "stt.reconnects_total",
      "ingest.frames_dropped_connecting_total",
    ].some((k) => r.counters[k] > 0)
  );
}
function arm(rows) {
  const cases = rows.flatMap((r) => r.cases);
  return {
    runs: rows.length,
    ...(rows[0].digest === amountDigest
      ? { credited: cases.filter((c) => c.credited).length }
      : {}),
    faultyRuns: rows.filter(broken).length,
    errors: total(rows, "errors"),
    unassigned: total(rows, "unassigned"),
    partials: total(rows, "partials"),
    finals: total(cases, "finals"),
    turns: total(cases, "turns"),
    usable: total(cases, "usable"),
    expected: cases.length,
    early: total(cases, "early"),
    split: total(cases, "split"),
    words: total(cases, "words"),
    cueFlushes: total(cases, "cueFlushes"),
    resumed: total(cases, "resumed"),
    maxLagMs: Math.max(...rows.map((r) => r.maxLagMs)),
    cpuSeconds: stats(rows.map((r) => Number((r.user + r.system).toFixed(3)))),
    wallSeconds: stats(rows.map((r) => r.wall)),
    estimatedUsd: total(rows, "estimatedUsd"),
  };
}
function timings(list) {
  const valid = list.filter((c) => c.usable);
  return {
    usable: valid.length,
    early: total(list, "early"),
    split: total(list, "split"),
    cueFlushes: total(list, "cueFlushes"),
    resumed: total(list, "resumed"),
    finalMs: stats(valid.map((c) => c.finalMs)),
    turnMs: stats(valid.map((c) => c.turnMs)),
  };
}
function compare(control, commercial, index, healthy) {
  const a = control.map((r) => r.cases[index]);
  const b = commercial.map((r) => r.cases[index]);
  const amounts = control[0].digest === amountDigest;
  const paired =
    healthy &&
    a.every(
      (c, i) =>
        c.usable &&
        b[i].usable &&
        (amounts ? b[i].credited === true : b[i].cueFlushes > 0)
    );
  const before = timings(a),
    after = timings(b);
  const savedMs = paired
    ? stats(a.map((c, i) => c.turnMs - b[i].turnMs))
    : null;
  return {
    control: before,
    commercial: after,
    savedMs,
    separated: paired
      ? after.turnMs.max < before.turnMs.min &&
        savedMs.median >
          Math.max(
            before.turnMs.max - before.turnMs.min,
            after.turnMs.max - after.turnMs.min
          )
      : null,
  };
}
export function summarizeSeries(rows) {
  assert.equal(rows.length, 10);
  const { options } = rows[0];
  const ids =
    rows[0].digest === amountDigest ? amountScripts.map(([id]) => id) : names;
  assert.equal(options.channels, "1");
  assert.equal(options.language, "en");
  assert.equal(options.diarize, "true");
  assert.equal(options.sample_rate, "16000");
  assert.equal(options.model, "nova-3");
  assert(["180", "200"].includes(options.endpointing));
  assert.equal(options.no_delay, "true");
  for (const [i, r] of rows.entries()) {
    validate(r, i, rows[0]);
  }
  const control = rows.filter((r) => r.arm === "control");
  const commercial = rows.filter((r) => r.arm === "commercial");
  const healthy = !rows.some(broken);
  return {
    releaseEvidence: false,
    revision: rows[0].revision,
    digest: rows[0].digest,
    control: arm(control),
    commercial: arm(commercial),
    cases: Object.fromEntries(
      ids.map((id, i) => [id, compare(control, commercial, i, healthy)])
    ),
  };
}
const whitespace = /\s+/u;
const prefix = "COMMERCIAL_REPORT ";
function collect(dir, alternating) {
  let previous = Number.NEGATIVE_INFINITY;
  return Array.from({ length: 10 }, (_, i) => {
    const arm = expectedArm(i, alternating);
    const base = join(dir, `${Math.floor(i / 2) + 1}-${arm}`);
    const recorded = statSync(`${base}.time`).mtimeMs;
    assert(recorded > previous, "Speech trials are out of order");
    previous = recorded;
    const lines = readFileSync(`${base}.log`, "utf8")
      .split("\n")
      .filter((line) => line.startsWith(prefix));
    assert.equal(lines.length, 1);
    const report = JSON.parse(lines[0].slice(prefix.length));
    const timing = readFileSync(`${base}.time`, "utf8")
      .trim()
      .split(whitespace)
      .map(Number);
    assert.equal(timing.length, 3);
    const [wall, user, system] = timing;
    return {
      ...report,
      ...(alternating ? { alternating: true } : {}),
      ordinal: i + 1,
      wall,
      user,
      system,
    };
  });
}
if (import.meta.main) {
  const [file, dir] = process.argv.slice(2);
  const collecting = file === "--collect";
  const rows = collecting
    ? collect(dir, process.argv.includes("--alternating"))
    : readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
  const report = summarizeSeries(rows);
  if (collecting) {
    for (const row of rows) {
      console.log(JSON.stringify(row));
    }
  } else {
    console.log(JSON.stringify(report, null, 2));
  }
}
