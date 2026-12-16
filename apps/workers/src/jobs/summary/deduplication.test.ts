import { expect, test } from "bun:test";
import { deduplicateItems } from "./deduplication";

test("overlapping chunks retain a changed date and collapse equivalent empty fields", () => {
  const original = { title: "Follow up", dueAt: "Friday" };
  expect(
    deduplicateItems([
      original,
      { description: null, dueAt: "Friday", title: "Follow up" },
      { ...original, dueAt: "Tuesday" },
    ])
  ).toHaveLength(2);
});
