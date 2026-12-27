import assert from "node:assert/strict";
import { alertPriority, personalCategory } from "@larity/contracts/alerts";
import { reference } from "../scripts/verification/alerts/english.js";
import { scoreLive } from "../scripts/verification/alerts/score.js";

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

function costs(report) {
  let total = 0;
  for (const key of lineItems) {
    const amount = report.billing[key];
    assert(
      Number.isFinite(amount) && amount >= 0,
      `Missing or invalid cost for ${key}`
    );
    total += amount;
  }
  assert(
    Number.isFinite(report.totalUsd) &&
      report.totalUsd > 0 &&
      Math.abs(report.totalUsd - total) < 0.005,
    "Unreconciled test spend"
  );
}
function label(duration, expected) {
  assert.equal(typeof expected.critical, "boolean");
  assert(Object.hasOwn(alertPriority, expected.category));
  assert(typeof expected.claim === "string" && expected.claim);
  assert(typeof expected.recipient === "string" && expected.recipient);
  if (personalCategory(expected.category)) {
    assert.equal(expected.recipient, "speaker");
  }
  assert(expected.speechEndMs <= duration);
}

function verifyAudience(row, duration, viewers) {
  const audiences = new Map();
  for (const expected of row.expected) {
    label(duration, expected);
    assert(viewers.has(expected.recipient), "Unknown expected recipient");
    const key = JSON.stringify([
      expected.category,
      expected.claim,
      expected.ruleId,
    ]);
    const audience = audiences.get(key) ?? {
      personal: personalCategory(expected.category),
      speechEndMs: expected.speechEndMs,
      critical: expected.critical,
      recipients: new Set(),
    };
    assert.equal(audience.speechEndMs, expected.speechEndMs);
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
}
function verifyDeliveries(samples, viewers) {
  const warnings = new Map();
  for (const { renders } of samples) {
    for (const render of renders) {
      assert(Object.hasOwn(alertPriority, render.category), "Unknown category");
      assert(viewers.has(render.recipient), "Unauthorized recipient");
      assert(typeof render.id === "string" && render.id.length);
      const identity = JSON.stringify([
        render.category,
        render.claim,
        render.ruleId,
      ]);
      const warning = warnings.get(render.id) ?? {
        identity,
        active: new Set(),
        withdrawn: false,
      };
      assert.equal(
        warning.identity,
        identity,
        "Inconsistent alert across recipients"
      );
      warnings.set(render.id, warning);
      if (personalCategory(render.category)) {
        assert.equal(
          render.recipient,
          "speaker",
          "Private alert reached another viewer"
        );
      }
      assert(
        !warning.active.has(render.recipient),
        "Repeated display in the same room"
      );
      warning.active.add(render.recipient);
    }
  }
  // A correction can refer to a different sample in this meeting. Consume
  // each recipient's receipt once, even if the samples arrive out of order.
  for (const { withdrawals } of samples) {
    for (const removal of withdrawals) {
      if (removal.session !== undefined) {
        assert.equal(removal.session, samples[0].session);
      }
      const warning = warnings.get(removal.id);
      assert(
        warning?.active.delete(removal.recipient),
        "Missing or already withdrawn display"
      );
      warning.withdrawn = true;
    }
  }
  for (const warning of warnings.values()) {
    assert(
      !(warning.withdrawn && warning.active.size),
      "Incomplete shared withdrawal"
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
  assert(
    authorizedViewers.every(
      (id) => typeof id === "string" && id.trim().length > 0
    )
  );
  assert(typeof session === "string" && session.length);
  assert(
    Number.isSafeInteger(startMs) &&
      startMs >= 0 &&
      Number.isSafeInteger(endMs) &&
      endMs - startMs >= hour
  );
  assert(Array.isArray(samples) && samples.length);
  let early = false,
    late = false;
  for (const row of samples) {
    assert.equal(row.session, session);
    assert.equal(row.missingRenderTimes, 0);
    assert(
      Array.isArray(row.errors) && row.errors.length === 0,
      "Unresolved test errors"
    );
    assert(
      Array.isArray(row.charges) && !row.charges.includes(null),
      "Unmetered request"
    );
    assert(
      Array.isArray(row.expected) &&
        Array.isArray(row.renders) &&
        Array.isArray(row.withdrawals)
    );
    verifyAudience(row, endMs - startMs, viewers);
    for (const expected of row.expected) {
      const time = startMs + expected.speechEndMs;
      assert(
        time >= commonStart && time <= commonEnd,
        "Outside shared load interval"
      );
      early ||= time - commonStart <= 600_000;
      late ||= commonEnd - time <= 600_000;
    }
  }
  assert(early && late, "Missing first or last ten-minute data");
  verifyDeliveries(samples, viewers);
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
  const score = scoreLive(samples);
  assert(score.eligible, "Combined rooms missed a live release target");
  for (const category of Object.keys(alertPriority)) {
    assert(
      score.categories[category]?.expected > 0,
      `Missing English coverage for ${category}`
    );
  }
  assert(
    samples.some((r) => r.expected.some((e) => e.ruleId)),
    "Missing custom rules"
  );
  assert(
    samples.some((r) => r.expectedWithdrawals?.length),
    "Missing correction cases"
  );
  costs(report);
  assert(
    score.chargeUsd - report.totalUsd < 0.005,
    "Sample charges exceed reconciled test spend"
  );
}
