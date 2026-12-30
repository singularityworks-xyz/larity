import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { frozenCases, runner } from "./commercial-decisions.js";

const prior = "We guarantee the Atlas shipment by Friday.";
const text = "We cannot guarantee the Atlas shipment by Friday.";
const reversal = frozenCases.find((c) => c.id === "reversal");
export const refusals = [
  frozenCases.find((c) => c.id === "refusal"),
  reversal,
  { id: "named", text, prior, expected: reversal.expected },
  {
    id: "other_order",
    text,
    prior: "We guarantee the Beacon shipment by Friday.",
    expected: [],
  },
  {
    id: "proposal",
    text,
    prior: "Could we guarantee the Atlas shipment by Friday?",
    expected: [],
  },
  {
    id: "stricter",
    text: "We cannot guarantee the Atlas shipment by Thursday.",
    prior,
    expected: [],
  },
  {
    id: "service",
    prior: "I promise emergency coverage throughout the weekend.",
    text: "I cannot promise emergency coverage throughout the weekend.",
    expected: reversal.expected,
  },
  {
    id: "unrelated",
    prior: "I promise emergency coverage throughout the weekend.",
    text: "I cannot promise regular maintenance throughout the weekend.",
    expected: [],
  },
];
if (import.meta.main) {
  assert(
    process.env.META_API_KEY &&
      process.env.LIVE_AI_PROVIDER === "meta" &&
      process.argv[2] === "--live"
  );
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const run = runner(false);
  for (let round = 1; round <= 5; round++) {
    for (const item of round % 2 ? refusals : refusals.toReversed()) {
      const result = await run(item);
      console.log(JSON.stringify({ revision, round, id: item.id, ...result }));
    }
  }
}
