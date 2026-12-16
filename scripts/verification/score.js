import { ok } from "node:assert/strict";
import fixtures from "./fixtures.json" with { type: "json" };

function sumCharges(charges) {
  return charges.reduce((total, amount) => {
    ok(Number.isFinite(amount) && amount >= 0);
    return total + amount;
  }, 0);
}

// The replay clock uses a common monotonic origin for capture and render.
export function score(traces) {
  const seen = new Set();
  const latencies = [];
  let timely = 0,
    correct = 0,
    rendered = 0,
    opportunities = 0,
    wrongRecipient = 0,
    cost = 0;
  for (const { id, speechEndMs, alerts, charges } of traces) {
    ok(
      Number.isInteger(id) && fixtures[id] && !seen.has(id),
      "missing, duplicate or unknown fixture"
    );
    seen.add(id);
    const [, expected] = fixtures[id];
    ok(Number.isFinite(speechEndMs) && speechEndMs >= 0);
    if (expected !== "none") {
      opportunities++;
    }
    let matched = false;
    cost += sumCharges(charges);
    for (const { category, recipient, renderedMs } of alerts.toSorted(
      (a, b) => a.renderedMs - b.renderedMs
    )) {
      ok(Number.isFinite(renderedMs) && renderedMs >= speechEndMs);
      rendered++;
      if (recipient !== "host") {
        wrongRecipient++;
        continue;
      }
      if (matched || category !== expected || expected === "none") {
        continue;
      }
      matched = true;
      correct++;
      const delay = renderedMs - speechEndMs;
      latencies.push(delay);
      if (delay <= 1500) {
        timely++;
      }
    }
  }
  ok(seen.size === fixtures.length, "incomplete corpus");
  latencies.sort((a, b) => a - b);
  const percentile = (fraction) =>
    latencies[Math.ceil(latencies.length * fraction) - 1] ?? null;
  return {
    precision: rendered ? correct / rendered : null,
    timelyRecall: timely / opportunities,
    wrongRecipient,
    falseAlerts: rendered - correct,
    p50: percentile(0.5),
    p95: percentile(0.95),
    cost,
  };
}
