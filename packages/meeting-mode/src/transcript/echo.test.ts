import { expect, test } from "bun:test";
import { isEcho } from "./echo";

test("echo suppression preserves negation, prices and distinct replies", () => {
  const turn = (text: string, timestamp = 1) => ({
    text,
    timestamp,
    duration: 2,
  });
  expect(isEcho(turn("Yes."), turn("yes", 1.1))).toBe(true);
  expect(isEcho(turn("Yes."), turn("yes", 3))).toBe(false);
  expect(isEcho(turn("We can agree"), turn("We cannot agree"))).toBe(false);
  expect(isEcho(turn("कर सकते हैं।"), turn("नहीं कर सकते हैं।"))).toBe(false);
  expect(isEcho(turn("Cost is ₹1.50"), turn("Cost is ₹150"))).toBe(false);
});
