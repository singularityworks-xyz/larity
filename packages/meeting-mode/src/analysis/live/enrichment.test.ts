import { expect, test } from "bun:test";
import { groupedClassifierBudget } from "./enrichment";

test("queued jobs retain inference time within a single five second deadline", () => {
  expect(groupedClassifierBudget(0)).toBe(5000);
  expect(groupedClassifierBudget(215.2)).toBe(4784);
  expect(groupedClassifierBudget(500)).toBe(4500);
  expect(groupedClassifierBudget(1280.35)).toBe(3719);
  expect(groupedClassifierBudget(2770)).toBe(2230);
  expect(groupedClassifierBudget(3000)).toBe(0);
  expect(groupedClassifierBudget(7200)).toBe(0);
  for (let age = 0; age < 3000; age += 17) {
    expect(age + groupedClassifierBudget(age)).toBe(5000);
  }
});
