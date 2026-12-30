import { expect, test } from "bun:test";
import { desktopBudgets } from "./desktop-budget.js";

const first = {
  caseId: "one",
  recipient: "speaker",
  outcome: "late",
  displayMs: 2400,
  measured: { decisionMs: 1500, preparationMs: 500 },
};
const second = { ...first, recipient: "teammate", displayMs: 2500 };

test("decision budgets retain the slowest viewer and the strict two second boundary", () => {
  expect(desktopBudgets([second, first])).toEqual([
    {
      caseId: "one",
      displayMs: 2500,
      decisionMs: 1500,
      preparationMs: 500,
      decisionFor1500Ms: 500,
      decisionForUnder2000Ms: 999,
      withoutPreparationMs: 2000,
    },
  ]);
  const slow = { ...first, displayMs: 3500 };
  expect(desktopBudgets([slow])[0]).toMatchObject({
    decisionFor1500Ms: null,
    decisionForUnder2000Ms: null,
  });
});

test("an absent display or unverifiable shared decision leaves the entire issue unmeasured", () => {
  for (const patch of [
    { outcome: "recovered" },
    { displayMs: undefined },
    { measured: undefined },
    { recipient: "speaker" },
    { measured: { decisionMs: 1499, preparationMs: 500 } },
    { displayMs: 1800 },
  ]) {
    expect(desktopBudgets([first, { ...second, ...patch }])).toEqual([
      { caseId: "one", displayMs: null },
    ]);
  }
});
