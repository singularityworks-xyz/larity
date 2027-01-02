import { expect, test } from "bun:test";
import { simulate } from "./commercial-sensitivity.js";

test("a provider reply after resumed speech loses early confirmation credit", () => {
  const pcm = Buffer.alloc(32_000 * 3);
  pcm.fill(20, 0, 32_000 * 2);
  pcm.fill(20, 32_000 * 2.3, 32_000 * 2.6);
  const stimulus = { pcm, end: 2000, text: "We guarantee delivery on Friday." };
  const result = simulate(stimulus, 0);
  expect(result.requests).toBe(32);
  expect(result.uninterrupted).toEqual([32, 0, 0]);
  expect(
    simulate(
      { ...stimulus, text: "We guarantee delivery in two to four days." },
      0
    ).requests
  ).toBe(0);
  expect(simulate(stimulus, 544).requests).toBe(0);
  expect(JSON.stringify(result)).not.toContain("Friday");
});
