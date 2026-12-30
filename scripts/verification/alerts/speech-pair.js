import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { alertPriority } from "@larity/contracts/alerts";
import { fixtureDigest, sourceClip } from "./speech-fixture.js";
import { readAudioReport, speechReport } from "./speech-report.js";

const revision = /^[a-f0-9]{40}$/u;

// Compare acoustic boundaries, never wall-clock arrival times. Keep text
// local and expose only agreement flags and counts.
function inputs(report, id) {
  const belongs = (t) =>
    t.ch === report.channel && sourceClip(report.cases, t)?.id === id;
  const finals = report.stt
    .map((s) => ({
      ch: s.ch,
      startMs: s.offset * 1000,
      durationMs: s.duration * 1000,
      text: s.text,
    }))
    .filter(belongs);
  const turns = report.turns
    .filter(belongs)
    .map((t) => [
      t.startMs,
      t.durationMs,
      t.text,
      t.revision,
      t.speaker,
      t.diarization,
      t.verified,
    ]);
  const wordEvidence = report.wordEvidence.filter((w) =>
    belongs({
      ch: w.track,
      startMs: w.start * 1000,
      durationMs: w.duration * 1000,
    })
  );
  return { finals, turns, wordEvidence };
}
function agreement(control, paired, id) {
  const a = inputs(control, id),
    b = inputs(paired, id);
  return {
    id,
    finals: [a.finals.length, b.finals.length],
    turns: [a.turns.length, b.turns.length],
    sameFinalText:
      a.finals.length > 0 &&
      isDeepStrictEqual(
        a.finals.map((f) => f.text),
        b.finals.map((f) => f.text)
      ),
    sameWordDiagnostics:
      a.wordEvidence.length > 0 &&
      isDeepStrictEqual(a.wordEvidence, b.wordEvidence),
    sameFinals: a.finals.length > 0 && isDeepStrictEqual(a.finals, b.finals),
    sameTurnText:
      a.turns.length > 0 &&
      isDeepStrictEqual(
        a.turns.map((t) => t[2]),
        b.turns.map((t) => t[2])
      ),
    sameTurns: a.turns.length > 0 && isDeepStrictEqual(a.turns, b.turns),
  };
}
function summarize(report) {
  const {
    live,
    issues,
    routingErrors,
    runs,
    timing,
    riskPhrase,
    categoryOnly,
  } = speechReport([report]);
  const [run] = runs;
  const statuses = report.wordEvidence
    .flatMap((f) => f.amountEvidence ?? [])
    .map((t) => t.status);
  const counts = {};
  for (const key of [
    "literal",
    "unverified",
    "missing_source",
    "approximate",
    "inconsistent_total",
    "alternatives",
    "unspecified_unit",
  ]) {
    counts[key] = statuses.filter((s) => s === key).length;
  }
  const integrity = [
    "durable",
    "recorded",
    "isolated",
    "receipts",
    "speakerSignals",
  ].every((k) => report.integrity[k] === true);
  return {
    integrity,
    phraseClock: riskPhrase?.clock,
    phraseRecipients: riskPhrase?.strict.recipients.map((r) => ({
      caseId: r.caseId,
      recipient: r.recipient,
      outcome: r.outcome,
      displayMs: r.displayMs,
    })),
    markedDecisions: report.marks?.filter((m) => m.stage === "finish").length,
    measuredReceipts: timing.recipients.filter((r) =>
      Number.isFinite(r.measured?.dispatchMs)
    ).length,
    routingErrors,
    lagMs: run.lagMs,
    failedEmbeddings: run.failedEmbeddings,
    turns: run.turns,
    finals: report.stt.length,
    incomplete: report.traces.filter((t) => t.incomplete).length,
    recovered: report.turns.filter((t) => t.state === "recovered").length,
    unresolved: live.unresolved,
    evidence: {
      finals: report.wordEvidence.length,
      complete: report.wordEvidence.filter((f) => f.complete).length,
      amounts: counts,
    },
    cost: run.cost,
    issues,
    categoryOnly: categoryOnly.issues,
    phrase: riskPhrase?.strict.issues,
    viewers: {
      expected: live.expected,
      correct: live.correct,
      rendered: live.rendered,
      early: live.early,
      late: live.late,
      missingPaint: live.missingRenderTimes,
      duplicates: live.duplicates,
      errors: live.errors,
      unaccounted: live.unaccounted,
    },
    recipients: timing.recipients,
    alerts: run.events.map((e) => ({
      source: e.source,
      category: Object.hasOwn(alertPriority, e.category)
        ? e.category
        : "unknown",
      rule: e.ruleId,
      displayMs: e.displayMs,
    })),
  };
}

export function auditPair(control, paired) {
  for (const [expected, r] of [
    [false, control],
    [true, paired],
  ]) {
    assert.equal(r.digest, fixtureDigest);
    assert.equal(r.profile, "deepgram-ember");
    assert.equal(r.mode, "grouped");
    assert.equal(r.language, "en");
    assert.equal(r.channel, 0);
    assert.equal(r.experiments.paired, expected);
    assert.equal(r.experiments.evidence, true);
    assert(["outage", "provider"].includes(r.embeddingMode));
    assert(typeof r.revision === "string" && revision.test(r.revision));
    assert.equal(typeof r.experiments.dualUrgent, "boolean");
    assert.equal(typeof r.experiments.commercialCues, "boolean");
  }
  assert.deepEqual(paired.experiments, {
    ...control.experiments,
    paired: true,
  });
  for (const field of [
    "frames",
    "revision",
    "embeddingMode",
    "cueEndpoints",
    "reference",
  ]) {
    assert.equal(control[field], paired[field]);
  }
  return {
    releaseEvidence: false,
    revision: control.revision,
    digest: fixtureDigest,
    embeddingMode: control.embeddingMode,
    cueEndpoints: control.cueEndpoints,
    commercialCues: control.experiments.commercialCues,
    dualUrgent: control.experiments.dualUrgent,
    control: summarize(control),
    paired: summarize(paired),
    inputs: control.cases.map((c) => agreement(control, paired, c.id)),
  };
}
if (import.meta.main) {
  const [first, second] = process.argv.slice(2);
  console.log(
    JSON.stringify(
      auditPair(readAudioReport(first), readAudioReport(second)),
      null,
      2
    )
  );
}
