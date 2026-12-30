import assert from "node:assert/strict";
import { alertPriority, personalCategory } from "@larity/contracts/alerts";
import { validReasonBox } from "../scripts/verification/alerts/display.js";
import { reference } from "../scripts/verification/alerts/english.js";
import { validateRoomIntegrity } from "../scripts/verification/alerts/load-integrity";
import { validateLoadStages } from "../scripts/verification/alerts/load-stages";
import {
  requireAdjudication,
  scoreLive,
} from "../scripts/verification/alerts/score.js";

import { workloadDigest } from "../scripts/verification/alerts/workload.js";

const hour = 3_600_000;
const digest = /^[0-9a-f]{64}$/;
const lineItems = [
  "transcription",
  "decision",
  "classifier",
  "embeddings",
  "retries",
  "recovery",
  "infrastructure",
];

function nonblank(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function usd(value) {
  assert(Number.isFinite(value) && value >= 0, "Missing or invalid charge");
  return value;
}

function reconcile(actual, billed) {
  // A half cent can round slightly down when subtracting two USD totals.
  const tolerance = 0.005 - Number.EPSILON * Math.max(actual, billed);
  assert(
    actual === billed ||
      (actual > 0 && billed > 0 && Math.abs(actual - billed) < tolerance),
    "Unreconciled test spend"
  );
}

function costs(report, samples, measured) {
  assert.deepEqual(
    Object.keys(report.billing).sort(),
    lineItems.toSorted(),
    "Unexpected billing lines"
  );
  const chargeIds = new Set();
  const totals = new Map();
  for (const row of samples) {
    for (const { id, kind, usd: amount } of row.charges) {
      assert(
        nonblank(id) && !chargeIds.has(id),
        "Missing or repeated charge ID"
      );
      chargeIds.add(id);
      assert(lineItems.includes(kind), "Unknown billing line");
      totals.set(kind, (totals.get(kind) ?? 0) + usd(amount));
    }
  }
  let total = 0;
  for (const key of lineItems) {
    const amount = usd(report.billing[key]);
    reconcile(usd(totals.get(key)), amount);
    total += amount;
  }
  reconcile(total, usd(report.totalUsd));
  reconcile(measured, report.totalUsd);
}

function canonicalTurns(row, seen, duration) {
  assert(Array.isArray(row.turns), "Missing canonical workload");
  const turns = new Map();
  for (const turn of row.turns) {
    assert(nonblank(turn.id) && !seen.has(turn.id), "Missing or repeated turn");
    assert(
      nonblank(turn.speakerId) && [0, 1].includes(turn.channel),
      "Unknown speaker or channel"
    );
    assert(
      Number.isFinite(turn.startMs) &&
        Number.isFinite(turn.endMs) &&
        turn.startMs >= 0 &&
        turn.startMs < turn.endMs &&
        turn.endMs <= duration,
      "Invalid turn times"
    );
    assert(
      ["complete", "filtered", "recovered"].includes(turn.state),
      "Incomplete turn"
    );
    seen.add(turn.id);
    turns.set(turn.id, turn);
  }
  assert.equal(row.evaluations, turns.size);
  assert.equal(row.accounted, turns.size);
  return turns;
}

function cue(event, turns, interval) {
  const turn = turns.get(event.turnId);
  const time = event.speechEndMs;
  assert(
    turn && Number.isFinite(time) && turn.startMs <= time && time <= turn.endMs,
    "Missing or invalid trigger time"
  );
  assert(
    time >= interval.start && time <= interval.end,
    "Outside shared load interval"
  );
  return turn;
}

function identity(event, turn, viewers) {
  assert(
    nonblank(event.category) && Object.hasOwn(alertPriority, event.category),
    "Unknown category"
  );
  assert(nonblank(event.claim));
  assert(
    event.ruleId === undefined || nonblank(event.ruleId),
    "Missing custom rule ID"
  );
  assert(viewers.has(event.recipient), "Unauthorized recipient");
  if (personalCategory(event.category)) {
    assert.equal(turn.speakerId, "speaker");
    assert.equal(
      event.recipient,
      "speaker",
      "Private alert reached another viewer"
    );
  }
  return JSON.stringify([turn.id, event.category, event.claim, event.ruleId]);
}

function verifyAudience(row, turns, viewers, interval) {
  requireAdjudication(row.expected);
  const audiences = new Map();
  for (const expected of row.expected) {
    assert.equal(typeof expected.critical, "boolean");
    const turn = cue(expected, turns, interval);
    const key = identity(expected, turn, viewers);
    const audience = audiences.get(key) ?? {
      alertId: expected.alertId,
      personal: personalCategory(expected.category),
      replacesId: expected.replacesId,
      speechEndMs: expected.speechEndMs,
      critical: expected.critical,
      recipients: new Set(),
    };
    assert.equal(
      audience.alertId,
      expected.alertId,
      "Inconsistent withdrawal target"
    );
    assert.equal(audience.speechEndMs, expected.speechEndMs);
    assert.equal(audience.replacesId, expected.replacesId);
    assert.equal(audience.critical, expected.critical);
    assert(
      !audience.recipients.has(expected.recipient),
      "Duplicate expectation"
    );
    audience.recipients.add(expected.recipient);
    audiences.set(key, audience);
  }
  for (const { personal, recipients } of audiences.values()) {
    assert(recipients.has("speaker"));
    if (!personal) {
      assert.equal(
        recipients.size,
        viewers.size,
        "Incomplete team expectation"
      );
    }
  }
  return audiences;
}

// Audio sample offsets and display clocks can round a millisecond apart.
// The labeled risk may end earlier. Its timestamp still starts the latency clock.
function afterFinal(time, turn) {
  return (
    Number.isFinite(time) && time >= turn.startMs && time + 1 >= turn.endMs
  );
}

function displays(row, turns, viewers, warnings, duration, audiences) {
  // Include unmatched and recovered displays, which earn no live credit.
  const ids = new Map();
  for (const render of row.renders) {
    const turn = turns.get(render.turnId);
    assert(
      turn && turn.state !== "filtered",
      "No evaluated trigger for display"
    );
    assert(
      turn.state !== "recovered" || render.recovered === true,
      "Recovered turn reported live"
    );
    assert(
      validReasonBox(render.reasonBox),
      "Missing or clipped reason visibility"
    );
    assert(nonblank(render.id));
    assert(
      afterFinal(render.renderedMs, turn) && render.renderedMs <= duration,
      "Display before final trigger or outside meeting"
    );
    const key = identity(render, turn, viewers);
    assert(
      !ids.has(key) || ids.get(key) === render.id,
      "Multiple IDs for one warning"
    );
    ids.set(key, render.id);
    const audience = audiences.get(key);
    assert.equal(
      render.replacesId,
      audience?.replacesId,
      "Replacement target mismatch"
    );
    const warning = warnings.get(render.id) ?? {
      key,
      turn,
      category: render.category,
      active: new Map(),
      alertId: audience?.alertId,
      triggerTime: audience?.speechEndMs ?? turn.startMs,
      withdrawn: new Set(),
    };
    assert.equal(warning.key, key, "Inconsistent alert across recipients");
    assert(
      !warning.active.has(render.recipient),
      "Repeated display in the same room"
    );
    warning.active.set(render.recipient, render.renderedMs);
    warnings.set(render.id, warning);
  }
  // Check the labeled viewers before applying any withdrawals. A replacement
  // may itself be withdrawn by a later correction.
  for (const [key, audience] of audiences) {
    if (audience.replacesId !== undefined) {
      assert.equal(
        warnings.get(ids.get(key))?.active.size,
        audience.recipients.size,
        "Missing replacement display"
      );
    }
  }
}

function corrections(row, turns, warnings, interval) {
  const labels = new Map();
  for (const edit of row.expectedWithdrawals ?? []) {
    const turn = cue(edit, turns, interval);
    const warning = warnings.get(edit.id);
    assert(
      warning?.active.has(edit.recipient),
      "Missing or already withdrawn display"
    );
    assert.equal(warning.alertId, edit.id, "Incorrect withdrawal target");
    assert.notEqual(
      warning.category,
      "information_risk",
      "Disclosures cannot be withdrawn"
    );
    assert(
      turn.state !== "filtered" &&
        turn.speakerId === warning.turn.speakerId &&
        turn.channel === warning.turn.channel &&
        turn.startMs > warning.turn.startMs &&
        edit.speechEndMs > warning.triggerTime,
      "Invalid correction source"
    );
    assert(
      warning.active.get(edit.recipient) <= turn.endMs + 1,
      "Stale display after correction"
    );
    const key = JSON.stringify([turn.id, edit.speechEndMs]);
    warning.correction ??= key;
    assert.equal(
      warning.correction,
      key,
      "Inconsistent correction across viewers"
    );
    labels.set(JSON.stringify([edit.id, edit.recipient]), edit);
  }
  for (const removal of row.withdrawals) {
    assert.equal(
      removal.session,
      row.session,
      "Missing or wrong withdrawal session"
    );
    const label = labels.get(JSON.stringify([removal.id, removal.recipient]));
    assert(label && label.turnId === removal.turnId, "Unexpected withdrawal");
    const warning = warnings.get(removal.id);
    const time = removal.withdrawnMs;
    assert(
      afterFinal(time, turns.get(label.turnId)) &&
        time >= label.speechEndMs &&
        time >= warning.active.get(removal.recipient) &&
        time <= interval.duration,
      "Invalid withdrawal time"
    );
    warning.active.delete(removal.recipient);
    warning.withdrawn.add(removal.recipient);
  }
}

function replacements({ expected }, warnings) {
  for (const risk of expected) {
    if (risk.replacesId === undefined) {
      continue;
    }
    // A correction may also raise independent risks with their own audience.
    const prior = warnings.get(risk.replacesId);
    assert(prior?.withdrawn.has(risk.recipient), "Replacement changed viewer");
    assert.equal(
      personalCategory(risk.category),
      personalCategory(prior.category),
      "Replacement changed visibility"
    );
    assert.equal(
      prior.correction,
      JSON.stringify([risk.turnId, risk.speechEndMs]),
      "Replacement not bound to the correction"
    );
  }
}

function sessionSamples(room, commonStart, commonEnd) {
  const { session, startMs, endMs, samples, authorizedViewers } = room;
  assert(Array.isArray(authorizedViewers));
  const viewers = new Set(authorizedViewers);
  assert(
    viewers.size >= 2 &&
      viewers.has("speaker") &&
      viewers.size === authorizedViewers.length
  );
  assert(authorizedViewers.every(nonblank));
  assert(nonblank(session));
  assert(
    Number.isSafeInteger(startMs) &&
      startMs >= 0 &&
      Number.isSafeInteger(endMs) &&
      endMs - startMs >= hour
  );
  assert(Array.isArray(samples) && samples.length);
  const seen = new Set();
  const warnings = new Map();
  const interval = {
    start: commonStart - startMs,
    end: commonEnd - startMs,
    duration: endMs - startMs,
  };
  const sources = new Map();
  let early = false,
    late = false;
  for (const row of samples) {
    assert.equal(row.session, session);
    assert(nonblank(row.id));
    assert.equal(row.missingRenderTimes, 0);
    assert(
      Array.isArray(row.errors) && row.errors.length === 0,
      "Unresolved test errors"
    );
    assert(
      Array.isArray(row.charges) &&
        row.charges.length &&
        !row.charges.includes(null),
      "Unmetered request"
    );
    assert(
      Array.isArray(row.expected) &&
        Array.isArray(row.renders) &&
        Array.isArray(row.withdrawals)
    );
    const turns = canonicalTurns(row, seen, interval.duration);
    sources.set(row, turns);
    const audiences = verifyAudience(row, turns, viewers, interval);
    displays(row, turns, viewers, warnings, interval.duration, audiences);
    for (const expected of row.expected) {
      early ||= expected.speechEndMs - interval.start <= 600_000;
      late ||= interval.end - expected.speechEndMs <= 600_000;
    }
  }
  assert(early && late, "Missing first or last ten-minute data");
  // A correction may refer to an earlier display in another sample of this room.
  for (const row of samples) {
    corrections(row, sources.get(row), warnings, interval);
    replacements(row, warnings);
  }
  for (const warning of warnings.values()) {
    assert(
      !(warning.correction && warning.active.size),
      "Incomplete shared withdrawal"
    );
  }
  assert(scoreLive(samples).eligible, "Meeting missed a live release target");
  return samples;
}

// Recompute on redacted signed observations, never on a caller-supplied
// pass flag. Check that all room intervals share the same full hour.
export function validateLiveAlerts(report) {
  const evidence = report.languages.en;
  assert.equal(evidence.profile, "provider-backed");
  assert.equal(evidence.embeddingMode, "provider");
  assert.equal(evidence.stt, reference.stt);
  assert.equal(evidence.model, reference.model);
  assert.equal(evidence.reference, reference.commit);
  assert.equal(evidence.clock, "last-word-to-desktop");
  assert(
    typeof evidence.labelsSha256 === "string" &&
      digest.test(evidence.labelsSha256)
  );
  assert.equal(evidence.labelsSha256, evidence.referenceLabelsSha256);
  const { rooms } = evidence;
  assert(Array.isArray(rooms) && rooms.length === 100);
  assert.equal(new Set(rooms.map((r) => r.session)).size, 100);
  const latestStart = Math.max(...rooms.map((r) => r.startMs));
  const earliestEnd = Math.min(...rooms.map((r) => r.endMs));
  assert(
    earliestEnd - latestStart >= Math.max(hour, report.sustainedSeconds * 1000),
    "No concurrent provider-backed hour"
  );
  const samples = rooms.flatMap((room) =>
    sessionSamples(room, latestStart, earliestEnd)
  );
  assert.equal(
    report.realConcurrentUsers,
    rooms.reduce((sum, r) => sum + r.authorizedViewers.length, 0)
  );
  const durationMs = rooms.reduce((sum, r) => sum + (r.endMs - r.startMs), 0);
  assert(Number.isSafeInteger(durationMs));
  assert.equal(
    Math.round(report.realMeetingHours * hour),
    durationMs,
    "Meeting-hours disagree with rooms"
  );
  const delivered = new Set();
  let custom = false;
  const score = scoreLive(samples, (render) => {
    delivered.add(render.category);
    custom ||= !!render.ruleId;
  });
  assert(score.eligible, "Combined rooms missed a live release target");
  for (const category of Object.keys(alertPriority)) {
    assert(delivered.has(category), `Missing English coverage for ${category}`);
  }
  assert(custom, "Missing live custom rules");
  assert(
    samples.some((r) => r.expectedWithdrawals?.length),
    "Missing correction cases"
  );
  costs(report, samples, score.chargeUsd);
  assert.equal(
    workloadDigest(rooms),
    evidence.labelsSha256,
    "Reviewed workload changed"
  );
  const seenRequests = new Set();
  for (const room of rooms) {
    validateRoomIntegrity(room, seenRequests);
  }
  validateLoadStages(
    evidence.loadStages,
    latestStart,
    earliestEnd,
    seenRequests
  );
  validateHoldout(evidence.holdout);
}

function validateHoldout(holdout) {
  assert(Array.isArray(holdout?.meetings), "Missing independent holdout");
  assert(
    holdout.meetings.some((r) => r.partition === "development"),
    "Missing development groups"
  );
  // Only grouped admission needs the pinned development manifests. Keep
  // pause and baseline admission available without the audit files.
  const {
    evaluateHoldout,
  } = require("../scripts/verification/alerts/holdout.js");
  const { representative, challenge, coverage } = evaluateHoldout(
    holdout.meetings,
    holdout.labelsSha256
  );
  assert(
    representative?.eligibleOnPointEstimates &&
      representative.support.precision.sufficient,
    "Insufficient representative holdout"
  );
  assert(
    challenge?.eligibleOnPointEstimates &&
      challenge.support.recall.sufficient &&
      challenge.support.criticalRecall.sufficient,
    "Insufficient challenge holdout"
  );
  assert(
    !coverage.missing.length,
    `Missing holdout coverage ${coverage.missing.join(", ")}`
  );
}
