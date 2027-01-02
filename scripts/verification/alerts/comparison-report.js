import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { comparisonCases } from "./comparison-cases.js";
import { emberUsd } from "./usage.js";

function results() {
  return {
    quiet: 0,
    detected: 0,
    incomplete: 0,
    incompleteControls: 0,
    unmetered: 0,
    missed: 0,
    incorrect: 0,
    falseAlarms: 0,
    inputTokens: 0,
    outputTokens: 0,
    failuresByCase: {},
    durations: [],
  };
}

function outcome(item, row) {
  if (row.failed) {
    return "incomplete";
  }
  if (item.expected === null) {
    return row.observed.length ? "falseAlarms" : "quiet";
  }
  if (!row.observed.length) {
    return "missed";
  }
  const expected = [
    {
      category: item.expected,
      claim: 0,
      ref: "utterance:baseline",
      recipient: item.role ? "team" : "ada",
      severity: "high",
    },
  ];
  return isDeepStrictEqual(row.observed, expected) ? "detected" : "incorrect";
}

function finish({ durations, ...counts }) {
  durations.sort((a, b) => a - b);
  const middle = durations.length / 2;
  return {
    ...counts,
    estimatedUsd: counts.unmetered
      ? null
      : emberUsd(counts.inputTokens, counts.outputTokens),
    elapsedMs: {
      min: durations[0],
      median: (durations[middle - 1] + durations[middle]) / 2,
      max: durations.at(-1),
    },
  };
}

function validateRow(row, item, round, paired) {
  assert.deepEqual(
    [row.id, row.round, row.paired, row.expected],
    [item.id, round, paired, item.expected]
  );
  assert(Array.isArray(row.observed) && typeof row.failed === "boolean");
  for (const n of [row.inputTokens, row.outputTokens, row.elapsedMs]) {
    assert(Number.isSafeInteger(n) && n >= 0);
  }
  if (!row.inputTokens) {
    assert(row.failed && row.estimatedUsd === null);
    return;
  }
  assert.equal(row.estimatedUsd, emberUsd(row.inputTokens, row.outputTokens));
}

function accumulate(result, item, row) {
  const key = outcome(item, row);
  assert.equal(row.pass, key === "quiet" || key === "detected");
  result[key]++;
  result.unmetered += Number(row.inputTokens === 0);
  result.incompleteControls += Number(row.failed && item.expected === null);
  if (!row.pass) {
    result.failuresByCase[item.id] = (result.failuresByCase[item.id] ?? 0) + 1;
  }
  result.durations.push(row.elapsedMs);
  result.inputTokens += row.inputTokens;
  result.outputTokens += row.outputTokens;
}

// Recompute credit from the observations, checking the entire crossover order.
// Keep unmetered failures in the denominator and withhold the cost total.
export function summarizeTrial(rows) {
  const baseline = results(),
    candidate = results();
  assert.equal(rows.length, 10 * comparisonCases.length);
  let cursor = 0;
  for (let round = 1; round <= 5; round++) {
    for (const [index, item] of comparisonCases.entries()) {
      for (const paired of (round + index) % 2
        ? [false, true]
        : [true, false]) {
        const row = rows[cursor++];
        validateRow(row, item, round, paired);
        const result = paired ? candidate : baseline;
        accumulate(result, item, row);
      }
    }
  }
  return { baseline: finish(baseline), candidate: finish(candidate) };
}

if (import.meta.main) {
  const rows = readFileSync(process.argv[2], "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  console.log(JSON.stringify(summarizeTrial(rows), null, 2));
}
