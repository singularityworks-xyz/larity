import assert from "node:assert/strict";
import { frameBytes } from "@larity/contracts/audio";

export function checkReceipts(checks, expected, dropFirstAck) {
  for (const key of [
    "receiptFailures",
    "delayedChecks",
    "withheld",
    "timeouts",
  ]) {
    assert.equal(checks[key], 0, key);
  }
  assert.equal(checks.receipts, expected);
  assert.equal(checks.skippedReceipt, dropFirstAck);
  const retries = dropFirstAck ? 1 : 0;
  assert.equal(checks.receiptTimeouts, retries, "Unexpected receipt timeout");
  assert.equal(checks.retryPackets, retries, "Unexpected receipt retry");
}

function range(value, min, max, field) {
  assert(Number.isSafeInteger(value) && min <= value && value <= max, field);
}

// Reconstruct the existing capacity.js schedule. The final frame is followed
// by drain and replay, neither of which can count toward the wall-clock run.
export function validateGroupedTransport(soak) {
  const { meetings, sockets, seconds } = soak;
  assert.equal(soak.profile, "loopback-stub-speech");
  assert.equal(soak.transport, "grouped-receipts");
  const frames = Math.floor((seconds * 1000) / 32);
  const channels = meetings * 2;
  const rounds = Math.ceil(frames / 64);
  const bytes = channels * frames * frameBytes;
  assert(Number.isSafeInteger(bytes));
  range(soak.elapsedMs, seconds * 1000, seconds * 1050, "elapsedMs");
  range(soak.maxLagMs, 0, 1500, "maxLagMs");
  range(soak.drainMs, 0, 3000, "drainMs");
  const {
    publishToPersonalSocketP50Ms: p50,
    publishToPersonalSocketP95Ms: p95,
  } = soak;
  range(p50, 0, p95, "personal socket median");
  range(p95, 0, 800, "personal socket p95");
  assert.equal(soak.audioFrames, channels * frames);
  assert.equal(soak.logicalPcmBytes, bytes);
  assert.equal(soak.replay?.bytes, bytes);
  // The uninterrupted fixture uses the same first cut (64–127 frames)
  // for both channels of each room, then full 128-frame segments.
  const chunks = (first) => 1 + Math.ceil(Math.max(0, frames - first) / 128);
  range(
    soak.segments,
    channels * chunks(127),
    channels * chunks(64),
    "segments"
  );
  assert.equal(soak.segments % 2, 0, "unpaired recording segments");
  assert.equal(soak.replay.objects, soak.segments);
  assert.equal(soak.vad, rounds * sockets);
  assert.equal(soak.sharedDeliveries, rounds * sockets);
  // One personal alert per room each round, one per socket on round zero.
  assert.equal(soak.deliveries, (rounds - 1) * meetings + sockets);
  checkReceipts(
    soak,
    soak.sharedDeliveries + soak.deliveries,
    soak.skippedReceipt === true
  );
}
