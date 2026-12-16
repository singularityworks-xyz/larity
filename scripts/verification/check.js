import { deepStrictEqual } from "node:assert/strict";
export function check(name, observed, baseline, target) {
  const expected = process.env.VERIFY_TARGET === "1" ? target : baseline;
  deepStrictEqual(
    observed,
    expected,
    name +
      " observed " +
      JSON.stringify(observed) +
      ", expected " +
      JSON.stringify(expected)
  );
  console.log("OBSERVED", name, JSON.stringify(observed));
}
