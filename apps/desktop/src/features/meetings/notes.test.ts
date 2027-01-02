import { expect, test } from "bun:test";
import { notesKey } from "./notes";

test("personal notes follow the meeting across sessions and isolate accounts", () => {
  const stored = new Map([[notesKey("a", "b:c"), "private"]]);
  expect(stored.get(notesKey("a", "b:c"))).toBe("private");
  expect(stored.has(notesKey("a:b", "c"))).toBe(false);
  expect(stored.has(notesKey("b", "b:c"))).toBe(false);
});
