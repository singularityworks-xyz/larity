import { expect, test } from "bun:test";
import { score } from "./commercial-replay.js";

const label = {
  id: "conditional",
  text: "We guarantee support unless you cancel.",
  start: 1000,
  end: 4500,
  sent: 4510,
  continued: true,
};
const turn = { text: label.text, start: 1010, end: 4420, at: 5130 };
test("a prefix published without its condition fails even if all words arrive later", () => {
  const pieces = [
    { ...turn, text: "We guarantee support.", end: 2300, at: 2600 },
    { ...turn, text: "Unless you cancel.", start: 2800 },
  ];
  const result = score([label], pieces, pieces);
  expect(result.cases[0]).toMatchObject({
    words: true,
    split: true,
    early: true,
    usable: false,
  });
  expect(result.cases[0].turnMs).toBeUndefined();
  expect(JSON.stringify(result)).not.toContain("support");
});
test("a provider split is safe only if the merger retains the whole qualified turn", () => {
  const result = score(
    [label],
    [
      { ...turn, text: "We guarantee support.", end: 2400 },
      { ...turn, text: "Unless you cancel.", start: 2700 },
    ],
    [turn]
  );
  expect(result.cases[0]).toMatchObject({
    finals: 2,
    turns: 1,
    turnMs: 620,
    usable: true,
  });
});
test("missing, altered, cross-case and premature results cannot earn speed credit", () => {
  for (const turns of [
    [],
    [{ ...turn, text: "We guarantee support." }],
    [{ ...turn, at: 4400 }],
  ]) {
    expect(score([label], [turn], turns).cases[0].usable).toBe(false);
  }
  const other = { ...label, id: "later", start: 5100, end: 8100, sent: 8120 };
  const combined = { ...turn, end: 6200, at: 8550 };
  const result = score([label, other], [turn], [combined]);
  expect(result.unassigned).toBe(1);
  expect(result.cases.every((c) => !c.usable)).toBe(true);
});

test("a turn cannot mask missing words in provider evidence or count a shutdown flush", () => {
  const missing = score(
    [label],
    [{ ...turn, text: "We guarantee support." }],
    [turn]
  );
  expect(missing.cases[0].usable).toBe(false);
  expect(
    score([label], [turn], [{ ...turn, drained: true }]).cases[0].usable
  ).toBe(false);
});

test("attribute the actual early flush and the resumed voice hint to their own provider segments", () => {
  const observed = score(
    [label],
    [{ ...turn, cueFlush: true, resumed: true }],
    [turn]
  );
  expect(observed.cases[0]).toMatchObject({ cueFlushes: 1, resumed: 1 });
  expect(score([label], [turn], [turn]).cases[0]).toMatchObject({
    cueFlushes: 0,
    resumed: 0,
  });
});
