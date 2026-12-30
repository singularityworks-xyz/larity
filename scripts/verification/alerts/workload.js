import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { requireWithdrawalTargets } from "./holdout-withdrawals.js";
import { checkCanaries } from "./load-integrity";

const digest = /^[0-9a-f]{64}$/u;
function reviewedSample({
  id,
  evaluations,
  turns,
  expected,
  expectedWithdrawals,
}) {
  return {
    id,
    evaluations,
    turns: turns.map(({ id: turnId, speakerId, channel, startMs, endMs }) => [
      turnId,
      speakerId,
      channel,
      startMs,
      endMs,
    ]),
    expected: expected.map((r) => [
      r.turnId,
      r.claim,
      r.category,
      r.ruleId,
      r.recipient,
      r.speechEndMs,
      r.critical,
      r.severity,
      r.evidenceId,
      r.usefulUntilMs,
      r.replacesId,
      r.alertId,
    ]),
    withdrawals: (expectedWithdrawals ?? []).map((w) => [
      w.turnId,
      w.id,
      w.recipient,
      w.speechEndMs,
    ]),
  };
}

// Keep the reviewer-defined array order. The signed observation may add
// runtime state, receipt clocks and costs without changing the review.
export function workloadDigest(rooms) {
  checkCanaries(rooms);
  for (const room of rooms) {
    requireWithdrawalTargets(room);
  }
  const hash = createHash("sha256").update("larity/grouped-workload/v3\n");
  for (const {
    session,
    sourceSha256,
    authorizedViewers,
    samples,
    tenantId,
    canary,
  } of rooms) {
    assert(
      typeof sourceSha256 === "string" && digest.test(sourceSha256),
      "Missing workload source digest"
    );
    hash
      .update(
        JSON.stringify([
          session,
          tenantId,
          canary,
          sourceSha256,
          authorizedViewers,
          samples.map(reviewedSample),
        ])
      )
      .update("\n");
  }
  return hash.digest("hex");
}
if (import.meta.main) {
  console.log(
    workloadDigest(JSON.parse(readFileSync(process.argv[2], "utf8")))
  );
}
