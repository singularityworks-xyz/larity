import { expect, test } from "bun:test";
import { groupedClassifierBudget } from "./enrichment";

test("only fresh jobs have grace and queue time is charged against the budget", () => {
  expect(groupedClassifierBudget(0)).toBe(5000);
  expect(groupedClassifierBudget(215.2)).toBe(4784);
  expect(groupedClassifierBudget(500)).toBe(2500);
  expect(groupedClassifierBudget(2770)).toBe(230);
  expect(groupedClassifierBudget(3000)).toBe(0);
  expect(groupedClassifierBudget(7200)).toBe(0);
});
