import assert from "node:assert/strict";
import { personalCategory } from "@larity/contracts/alerts";
import { distribution } from "./soak-metrics.js";
import { hasDisplayTiming, readAudioReport } from "./speech-report.js";
import { costEstimate } from "./usage.js";

function counts(values) {
  const result = new Map();
  for (const value of values) {
    result.set(value, (result.get(value) ?? 0) + 1);
  }
  return Object.fromEntries(result);
}
function issueSummary(events, turns, origin) {
  const event = events[0];
  const source = turns.get(event.uid);
  const delivered = events.filter(hasDisplayTiming);
  return {
    category: event.category,
    severity: event.severity,
    routing: event.routing,
    recovered: source?.state === "recovered" || !!event.recovered,
    sourceStartMs: source ? Math.round(source.startMs - origin) : null,
    sourceEndMs: source
      ? Math.round(source.startMs + source.durationMs - origin)
      : null,
    receivedMs: events.map((e) => e.at - origin),
    displayMs: delivered.map((e) => e.renderMs - origin),
    viewers: new Set(delivered.map((e) => e.viewer)).size,
  };
}

// Timings are positions on the recording. Only a reviewer can decide if the
// subject, audience and spoken evidence actually match an expected risk.
export function meetingReport(report) {
  assert.equal(report.profile, "reviewed-meeting");
  assert.equal(report.cases.length, 1);
  const origin = report.cases[0].first * 32;
  const turns = new Map(
    report.turns.filter((t) => t.revision === 1).map((t) => [t.uid, t])
  );
  const alerts = report.events.filter((e) => e.type === "alert");
  const byIssue = new Map();
  let duplicateDeliveries = 0;
  for (const event of alerts) {
    assert(event.id);
    const group = byIssue.get(event.id) ?? [];
    if (group.some((prior) => prior.viewer === event.viewer)) {
      duplicateDeliveries++;
      continue;
    }
    group.push(event);
    byIssue.set(event.id, group);
  }
  const rendered = [];
  let missingDisplays = 0;
  for (const group of byIssue.values()) {
    const pending = new Set(
      personalCategory(group[0].category)
        ? ["speaker"]
        : ["speaker", "teammate"]
    );
    for (const event of group.filter(hasDisplayTiming)) {
      rendered.push(event);
      if (!(event.wrongSession || event.wrongRecipient)) {
        pending.delete(event.viewer);
      }
    }
    missingDisplays += pending.size;
  }
  const original = Array.from(turns.values());
  const decisions = report.traces.filter((tr) => tr.invoked);
  return {
    releaseEvidence: false,
    digest: report.digest,
    mode: report.mode,
    language: report.language,
    integrity: report.integrity,
    framesPerStream: report.frames,
    finalTranscripts: report.stt.length,
    states: counts(original.map((t) => t.state ?? "untracked")),
    reasons: counts(original.filter((t) => t.reason).map((t) => t.reason)),
    reviewFindings: counts(
      original.flatMap((t) => t.findings?.map((f) => f.category) ?? [])
    ),
    pipelineTraces: report.traces.length,
    invoked: decisions.length,
    incomplete: decisions.filter((t) => t.incomplete).length,
    decisionMs: distribution(
      decisions.map((t) => t.ms?.tier4 ?? t.ms?.analysis)
    ),
    socketEvents: counts(report.faults.map((e) => e.code ?? e.type)),
    deliveryErrors: report.events.filter(
      (e) => e.wrongSession || e.wrongRecipient
    ).length,
    withdrawals: report.events.filter((e) => e.type === "alert_retracted")
      .length,
    duplicateDeliveries,
    displays: rendered.length,
    missingDisplays,
    socketToRenderMs: distribution(rendered.map((e) => e.renderMs - e.at)),
    cost: costEstimate({
      seconds: report.frames * 0.032,
      language: report.language,
      counters: report.counters,
    }),
    issues: Array.from(byIssue.values(), (group) =>
      issueSummary(group, turns, origin)
    ),
  };
}
if (import.meta.main) {
  console.log(
    JSON.stringify(meetingReport(readAudioReport(process.argv[2])), null, 2)
  );
}
