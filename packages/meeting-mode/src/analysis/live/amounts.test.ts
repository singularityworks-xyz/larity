import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { amounts, comparableAmounts } from "./amounts";
import { claimSpans } from "./claims";

function read(text: string, raw?: string, confidence = 1) {
  const [span] = claimSpans(text);
  assert(span);
  const words = text.split(" ").map((formatted, i) => ({
    formatted,
    raw: i === 0 && raw ? raw : formatted,
    confidence,
    speaker: 0,
    startSample: i * 800,
    endSample: (i + 1) * 800,
  }));
  return amounts(span, {
    text,
    sessionId: "s",
    utteranceId: "u",
    revision: 1,
    complete: true,
    fragments: [
      {
        channel: 0,
        diarizationIndex: 0,
        start: 0,
        duration: 1,
        offset: 0,
        text,
        evidence: { complete: true, parts: [{ text, words }] },
      },
    ],
  });
}

test("time-like bids and uncertain scales cannot become verified prices", () => {
  expect(read("1:30").terms).toEqual([]);
  for (const [literal, raw] of [
    ["$1.15", "115"],
    ["$1.20", "120"],
    ["$41,400", "1400"],
    ["$9.97", "997"],
    ["115", "115"],
    ["$2,030,000", "20-30k"],
  ]) {
    assert(literal);
    expect(read(literal, raw).terms[0]?.verified).toBe(false);
  }
  expect(read("18%", undefined, 0.2).terms[0]?.verified).toBe(false);
  expect(read("18%").terms[0]?.verified).toBe(true);
  expect(read("2026-12-30").terms.every((t) => !t.verified)).toBe(true);
});

test("retain both range endpoints and restarted terms without choosing one", () => {
  expect(
    read("$20k–30k").range?.map((t) => [t.value, t.scale, t.currency])
  ).toEqual([
    ["20", "k", "$"],
    ["30", "k", ""],
  ]);
  expect(read("$500 sorry $400")).toMatchObject({
    restarted: true,
    terms: [{ value: "500" }, { value: "400" }],
  });
  expect(read("about $1,400").terms[0]?.approximate).toBe(true);
  expect(read("$997 plus $420").terms).toHaveLength(1);
});

test("require identical scale, currency, billing and explicit units on both sides", () => {
  const first = read("$500 per month");
  expect(comparableAmounts(first, read("$600 per month"))).toBe(true);
  for (const other of [
    "€600 per month",
    "$600 per year",
    "$600k per month",
    "600 per month",
    "about $600 per month",
    "$600–700 per month",
    "$600 per month sorry $700",
  ]) {
    expect(comparableAmounts(first, read(other))).toBe(false);
  }
  expect(comparableAmounts(read("10 seats"), read("12 licenses"))).toBe(false);
});
