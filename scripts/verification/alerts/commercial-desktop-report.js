import assert from "node:assert/strict";
import {
  commercialOrder,
  commercialProfile,
  desktopLines,
  isAmountStream,
} from "./commercial-profile.js";
import { desktopBudgets } from "./desktop-budget.js";
import { displayBoundary } from "./display.js";
import { sourceClip } from "./speech-fixture.js";
import { readAudioReport, speechReport } from "./speech-report.js";

const counters = [
  "pipeline.live_unsupported_assurance_total",
  "pipeline.live_exclusive_normalized_total",
  "pipeline.drain_timeout_total",
  "stt.commercial_resumed_total",
  "stt.commercial_buffered_total",
  "stt.commercial_request_total",
  "stt.commercial_deferred_total",
  "stt.cue_armed_total",
  "stt.cue_stale_total",
  ...[
    "attribution",
    "missing_proof",
    "uncertain",
    "owner",
    "outcome",
    "question",
    "denial",
    "reported",
    "withdrawn",
    "speculative",
    "comparison_span",
    "missing_force",
  ].map((k) => `pipeline.live_assurance_${k}_total`),
];
const terminal = ["complete", "filtered", "recovered", "unresolved"];
const words = /[a-z0-9%]+/g;
const revisionPattern = /^[0-9a-f]{40}$/;
function normalize(s) {
  return s.toLowerCase().match(words)?.join(" ");
}
function arm(r) {
  assert.equal(r.profile, commercialProfile);
  assert.equal(r.mode, "grouped");
  assert.equal(r.language, "en");
  assert.equal(r.embeddingMode, "outage");
  assert.equal(r.cueEndpoints, false);
  assert.deepEqual(r.integrity, {
    speakerSignals: true,
    receipts: true,
    durable: true,
    recorded: true,
    isolated: true,
  });
  assert.equal(r.experiments.paired, true);
  assert.equal(r.experiments.evidence, true);
  for (const k of ["commercialCues", "dualUrgent"]) {
    assert.equal(typeof r.experiments[k], "boolean");
  }
  const {
    live,
    timing,
    routingErrors,
    runs: [run],
  } = speechReport([r]);
  const packets = r.events.filter((e) => e.type === "alert");
  assert(
    packets.every((e) => e.dualUrgent === r.experiments.dualUrgent),
    "Unexpected packet layout"
  );
  const metrics = { ...r.transcriptionCounters, ...r.counters };
  const amounts = isAmountStream(r.digest);
  const lines = desktopLines(r.digest);
  const credit = (r.marks ?? []).filter(
    (m) => m.stage === "merger_release" && m.silenceCredit
  );
  if (amounts) {
    assert.equal(r.experiments.commercialCues, true);
    assert.equal(typeof r.experiments.holdAmount, "boolean");
    assert(
      !(r.experiments.holdAmount && credit.length),
      "Unexpected control credit"
    );
  }
  const cases = commercialOrder(r.digest).map(({ id }) => {
    const phrases = lines.find(([key]) => key === id).slice(1);
    const turns = r.turns
      .filter(
        (t) =>
          t.verified === true && t.ch === 0 && sourceClip(r.cases, t)?.id === id
      )
      .sort((a, b) => a.startMs - b.startMs);
    return {
      id,
      ...(amounts
        ? { credited: turns.some((t) => credit.some((m) => m.uid === t.uid)) }
        : {}),
      matchedWords:
        normalize(turns.map((t) => t.text).join(" ")) ===
        normalize(phrases.join(" ")),
      turns: turns.map((t) => ({
        state: [...terminal, "deferred"].includes(t.state) ? t.state : "other",
        attempt: Number(t.attempt) || null,
      })),
    };
  });
  const {
    issues,
    correct,
    expected,
    rendered,
    underTwoSeconds,
    duplicates,
    wrongWithdrawals,
    missedWithdrawals,
    unaccounted,
    unresolved,
  } = live;
  return {
    ...(amounts ? { holdAmount: r.experiments.holdAmount } : {}),
    commercialCues: r.experiments.commercialCues,
    dualUrgent: r.experiments.dualUrgent,
    layoutPackets: packets.length,
    p50: live.p50,
    p95: live.p95,
    requiredLatency: live.requiredLatency,
    issues,
    correct,
    expected,
    rendered,
    underTwoSeconds,
    duplicates,
    wrongWithdrawals,
    missedWithdrawals,
    unaccounted,
    unresolved,
    routingErrors,
    faults: r.faults.length,
    lagMs: r.lagMs,
    pending: r.turns.filter((t) => !terminal.includes(t.state)).length,
    unmapped: r.turns.length - cases.reduce((n, c) => n + c.turns.length, 0),
    cases,
    events: run.events,
    removals: run.removals,
    recipients: timing.recipients,
    budgets: desktopBudgets(timing.recipients),
    cost: run.cost,
    counters: Object.fromEntries(
      counters
        .filter((k) => Number.isSafeInteger(metrics[k]))
        .map((k) => [k, metrics[k]])
    ),
  };
}
export function compareDesktop(a, b) {
  assert.match(a.revision, revisionPattern);
  assert.equal(a.revision, b.revision);
  assert.equal(a.reference, b.reference);
  assert.equal(a.digest, b.digest, "Mixed audio streams");
  const changes = (
    isAmountStream(a.digest) ? ["holdAmount"] : ["commercialCues", "dualUrgent"]
  ).filter((k) => a.experiments[k] !== b.experiments[k]);
  assert.equal(changes.length, 1);
  const [change] = changes;
  assert.deepEqual(
    { ...a.experiments, [change]: b.experiments[change] },
    b.experiments
  );
  return {
    releaseEvidence: false,
    digest: a.digest,
    displayBoundary: displayBoundary(a.reference),
    revision: a.revision,
    profile: commercialProfile,
    embeddingMode: "outage",
    change,
    arms: [arm(a), arm(b)],
  };
}
if (import.meta.main) {
  assert.equal(process.argv.length, 4);
  console.log(
    JSON.stringify(
      compareDesktop(...process.argv.slice(2).map(readAudioReport)),
      null,
      2
    )
  );
}
