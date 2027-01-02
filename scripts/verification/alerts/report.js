import { strict as assert } from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cases, reference } from "./english.js";
import { scoreLive } from "./score.js";

// The runner emits observations, never its own expected labels.
export function scoreEnglish(records) {
  const sessions = new Map();
  const traces = [];
  for (const row of records) {
    const fixture = cases.find((c) => c.id === row.id);
    assert(fixture, "unknown fixture");
    if (!sessions.has(row.session)) {
      sessions.set(row.session, new Set());
    }
    sessions.get(row.session).add(row.id);
    const expected = fixture.expected.flatMap((risk) => {
      const recipients =
        risk.recipient === "team" ? ["speaker", "teammate"] : ["speaker"];
      return recipients.map((recipient) => ({
        ...risk,
        recipient,
        speechEndMs: row.endByClaim[risk.claim],
      }));
    });
    traces.push({ ...row, expected });
  }
  for (const ids of sessions.values()) {
    assert.equal(ids.size, cases.length, "incomplete English replay");
  }
  return { reference, meetings: sessions.size, ...scoreLive(traces) };
}
if (import.meta.main) {
  const data = readFileSync(process.argv[2], "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const result = scoreEnglish(data);
  console.log(JSON.stringify(result, null, 2));
  if (!result.eligible) {
    process.exitCode = 1;
  }
}
