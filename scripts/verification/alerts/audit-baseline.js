import assert from "node:assert/strict";
import sales from "../../../.audit/alerts/client-sales-review.json";
import reviewed from "../../../.audit/alerts/five-meetings-review.json";
import { frozenMeetings } from "./frozen-meetings.js";

// Human verdicts describe these six captures only. They must never be
// assigned to candidate alerts by ordinal, source window or category.
function count(issues) {
  const verdicts = { correct: 0, partial: 0, unsupported: 0 };
  for (const issue of issues) {
    assert(Object.hasOwn(verdicts, issue.verdict), "Unknown verdict");
    verdicts[issue.verdict]++;
  }
  return {
    ...verdicts,
    total: issues.length,
    precision: issues.length ? verdicts.correct / issues.length : null,
  };
}

function summarize(issues) {
  return {
    generated: count(issues),
    individuallyRendered: count(issues.filter((i) => i.displayMs.length)),
    completeLive: count(issues.filter((i) => i.completeLiveDisplay)),
  };
}

export function auditBaseline(runs) {
  const groups = new Map();
  const meetings = {};
  assert.deepEqual(
    Object.keys(runs).sort(),
    Object.keys(frozenMeetings).sort(),
    "Unexpected recording set"
  );
  for (const [id, run] of Object.entries(runs)) {
    const map = frozenMeetings[id];
    assert.equal(run.digest, map.digest, "Recording mismatch");
    assert.equal(run.releaseEvidence, false);
    assert.equal(
      run.displays,
      run.issues.reduce((sum, i) => sum + i.displayMs.length, 0),
      "Display count mismatch"
    );
    for (const [index, issue] of run.issues.entries()) {
      assert.equal(issue.number, index + 1, "Missing or duplicate issue");
      assert.equal(issue.viewers, issue.displayMs.length);
      assert(issue.displayMs.every(Number.isFinite));
      assert(
        !issue.completeLiveDisplay || (issue.viewers > 0 && !issue.recovered)
      );
      const group = groups.get(issue.category) ?? [];
      group.push(issue);
      groups.set(issue.category, group);
    }
    meetings[id] = summarize(run.issues);
  }
  return {
    releaseEvidence: false,
    meetings,
    categories: Object.fromEntries(
      Array.from(groups, ([category, issues]) => [category, summarize(issues)])
    ),
    total: summarize([...groups.values()].flat()),
  };
}

if (import.meta.main) {
  console.log(
    JSON.stringify(auditBaseline({ ...reviewed.runs, sales }), null, 2)
  );
}
