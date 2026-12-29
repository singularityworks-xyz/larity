import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { summarizeTrial } from "./comparison-report.js";

const rows = readFileSync(
  new URL("../../../.audit/alerts/comparison-bf2a210d.jsonl", import.meta.url),
  "utf8"
)
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
test("the recorded trial distinguishes incomplete evaluations from evaluated silence", () => {
  const { baseline, candidate } = summarizeTrial(rows);
  expect(baseline).toMatchObject({ quiet: 32, detected: 35, incomplete: 0 });
  expect(candidate).toMatchObject({
    quiet: 34,
    detected: 15,
    incomplete: 15,
    missed: 5,
  });
});
test("truncated, duplicated, mislabelled and falsely successful trials cannot be reported", () => {
  expect(() => summarizeTrial(rows.slice(1))).toThrow();
  expect(() => summarizeTrial(rows.with(0, rows[1]))).toThrow();
  expect(() =>
    summarizeTrial(rows.with(0, { ...rows[0], expected: "client_backtrack" }))
  ).toThrow();
  expect(() =>
    summarizeTrial(rows.with(0, { ...rows[0], observed: [{}] }))
  ).toThrow();
});
