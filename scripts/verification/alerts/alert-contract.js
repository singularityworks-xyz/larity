// One process per simulated server. No hosted clients are contacted.
import assert from "node:assert/strict";
import { prisma } from "@larity/db";
import {
  claimMeeting,
  currentAlertContract,
  reserveMeeting,
} from "@larity/db/meeting-runtime";
import { getSessionLedger } from "../../../apps/workers/src/jobs/summary/commitments";
import { AlertPublisher } from "../../../packages/meeting-mode/src/alerts/publisher";
import {
  LiveDecisionAnalyzer,
  sessionAnalyzer,
} from "../../../packages/meeting-mode/src/analysis/live/live-decision";
import { DeepgramConnection } from "../../../packages/stt/src/deepgram/streaming/connection";

const [step, orgId, meetingId, host, sessionId] = process.argv.slice(2);
const scope = { orgId, meetingId };
const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.password, "fixture");
assert.equal(new URL(process.env.REDIS_URL).hostname, "127.0.0.1");
const ledger = () => getSessionLedger(orgId, sessionId, 1);
if (step === "reserve") {
  const lease = await reserveMeeting(scope, host, sessionId);
  assert.equal(lease.generation, 1);
} else if (step === "mismatch") {
  assert.equal(await claimMeeting(scope, "wrong-build"), null);
  await assert.rejects(ledger(), /alert contract/);
} else {
  assert.equal(step, "resume");
  const expected = `grouped-v2:11110:${process.env.LARITY_RELEASE}`;
  assert.equal(currentAlertContract(), expected);
  process.env.LIVE_ALERT_PAIRED = "false";
  process.env.LIVE_ALERT_DUAL_URGENT = "false";
  process.env.LIVE_ALERT_EVIDENCE = "false";
  process.env.DEEPGRAM_COMMERCIAL_CUES = "false";
  assert.equal(currentAlertContract(), expected);
  const lease = await claimMeeting(scope, "matching-build");
  assert.equal(lease.generation, 2);
  const connection = new DeepgramConnection(sessionId);
  assert(connection.evidence && connection.cue);
  let published;
  await new AlertPublisher({
    sessionId,
    redis: {
      publish: (_channel, payload) => {
        published = JSON.parse(payload);
        return Promise.resolve(1);
      },
    },
  }).publish({
    id: "one",
    category: "policy_violation",
    routing: "shared",
    dualUrgent: false,
  });
  assert.equal(published.dualUrgent, true);
  // Inspect the selected analyzer at its invocation boundary, before inference.
  LiveDecisionAnalyzer.prototype.analyze = function selected() {
    return Promise.resolve(this.paired);
  };
  assert.equal(await sessionAnalyzer().analyze({ sessionId }), true);
  assert.equal(await sessionAnalyzer(true).analyze({ sessionId }), true);
  assert.deepEqual((await ledger()).sources, []);
}
await prisma.$disconnect();
process.exit(0);
