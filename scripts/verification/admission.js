import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { prisma } from "@larity/db";
import {
  checkAdmission,
  claimMeeting,
  MeetingCapacityError,
  reserveMeeting,
} from "@larity/db/meeting-runtime";
import { SQL } from "bun";
import { admissionSql } from "../../infra/admission";
import { alertSettings } from "../../infra/alert-settings";
import { releaseId } from "../../infra/platform";
import {
  groupedFixtureEnv,
  simulatedProofForTests,
} from "./alerts/admission-fixture";
import { verifyHostSeat } from "./alerts/host";
import { fixtureEnv, passingFixture } from "./readiness-fixture";

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.password, "fixture");
assert.equal(process.env.LARITY_RELEASE, "fixture");
async function apply(cap, grouped = false) {
  const db = new SQL(process.env.DATABASE_URL, { max: 1 });
  try {
    const generate = grouped ? simulatedProofForTests : passingFixture;
    const raw = cap === 0 ? null : JSON.stringify(generate(cap));
    const profile = grouped ? groupedFixtureEnv : fixtureEnv;
    await db.unsafe(admissionSql(raw, profile)).simple();
  } finally {
    await db.close();
  }
}
await apply(0);
await assert.rejects(apply(10), /skipped admission cohort/);
for (const cap of [5, 10, 25, 50, 100, 0]) {
  await apply(cap);
  const row = await prisma.meetingAdmission.findUniqueOrThrow({
    where: { id: 1 },
  });
  assert.equal(row.capacity, cap);
}
// Rehearse both directions with signed-file verification excluded. This
// database is disposable and the observations are test-only synthetic data.
for (const grouped of [true, false]) {
  await apply(5, grouped);
  const row = await prisma.meetingAdmission.findUniqueOrThrow({
    where: { id: 1 },
  });
  assert.equal(row.capacity, 5);
  assert.equal(
    row.release,
    releaseId(grouped ? groupedFixtureEnv : fixtureEnv)
  );
  await assert.rejects(apply(10, !grouped), /Wrong release/);
  await apply(0);
}
console.log(
  "Verified grouped admission pause and baseline rollback in fixture database"
);
const org = await prisma.org.create({
  data: { slug: "admission", name: "admission" },
});
const client = await prisma.client.create({
  data: { name: "test", slug: "test", orgId: org.id },
});
const host = await prisma.user.create({
  data: {
    name: "test",
    email: "admission@example.invalid",
    orgId: org.id,
    id: crypto.randomUUID(),
  },
});
const policy = async (capacity, release = "fixture") =>
  await prisma.meetingAdmission.update({
    where: { id: 1 },
    data: { capacity, release },
  });
await policy(5, "previous");
await assert.rejects(checkAdmission(), MeetingCapacityError);
await policy(5);
await verifyHostSeat(client, host);
const scopes = await Promise.all(
  Array.from({ length: 12 }, async () => {
    const meeting = await prisma.meeting.create({
      data: {
        title: "capacity",
        clientId: client.id,
        participants: { create: { userId: host.id, role: "HOST" } },
      },
    });
    return { meetingId: meeting.id, orgId: org.id };
  })
);
const results = await Promise.allSettled(
  scopes.map((scope) => reserveMeeting(scope, host.id, crypto.randomUUID()))
);
const accepted = results.filter((r) => r.status === "fulfilled");
assert.equal(accepted.length, 5);
assert.equal(
  results.filter((r) => r.reason instanceof MeetingCapacityError).length,
  7
);
await policy(0);
await assert.rejects(checkAdmission(), MeetingCapacityError);
const lease = await claimMeeting(accepted[0].value, "reconnect");
assert.equal(lease.generation, 2);
await policy(10);
const { meetingSessionService } = await import(
  "../../apps/control/src/features/meetings/sessions/meeting-session.service"
);
const before = await prisma.meeting.count({ where: { clientId: client.id } });
const started = await Promise.allSettled(
  Array.from({ length: 12 }, () =>
    meetingSessionService.startAdhoc({ clientId: client.id }, host.id)
  )
);
assert.equal(started.filter((r) => r.status === "fulfilled").length, 5);
assert.equal(
  started.filter((r) => r.reason?.code === "CAPACITY_UNAVAILABLE").length,
  7
);
assert.equal(
  await prisma.meeting.count({ where: { clientId: client.id } }),
  before + 5
);
const { verifyMembership } = await import("./alerts/membership");
await verifyMembership(
  started.find((r) => r.status === "fulfilled").value,
  host
);
const { redis } = await import("@larity/db/redis");
redis.disconnect();
const candidate = {
  ...groupedFixtureEnv,
  LIVE_ALERT_EVIDENCE: "true",
  LIVE_ALERT_PAIRED: "true",
  LIVE_ALERT_DUAL_URGENT: "true",
  DEEPGRAM_COMMERCIAL_CUES: "true",
};
const release = releaseId(candidate);
await policy(100, release);
const { id: meetingId } = await prisma.meeting.create({
  data: {
    title: "Release profile",
    clientId: client.id,
    participants: { create: { userId: host.id, role: "HOST" } },
  },
});
const sessionId = crypto.randomUUID();
function server(step, patch = {}) {
  execFileSync(
    process.execPath,
    [
      "scripts/verification/alerts/alert-contract.js",
      step,
      org.id,
      meetingId,
      host.id,
      sessionId,
    ],
    {
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: process.env.DATABASE_URL,
        REDIS_URL: process.env.REDIS_URL,
        NODE_ENV: "test",
        META_API_KEY: "unused",
        LARITY_RELEASE: release,
        ...alertSettings(candidate),
        ...patch,
      },
      timeout: 15_000,
    }
  );
}
server("reserve");
const pinned = await prisma.meetingRuntime.findUniqueOrThrow({
  where: { meetingId },
});
assert.equal(pinned.alertContract, `grouped-v2:11110:${release}`);
server("mismatch", { LARITY_RELEASE: releaseId(groupedFixtureEnv) });
server("mismatch", { LIVE_ALERT_PAIRED: "false" });
server("mismatch", { LIVE_ALERT_DUAL_URGENT: "false" });
server("mismatch", { DEEPGRAM_COMMERCIAL_CUES: "false" });
server("resume");
console.log(
  "Verified grouped release pin across five server restarts, including matching speech, decisions, delivery and review"
);
await policy(100);
console.log(
  "Verified shared capacity, stale release rejection, pause and owner recovery"
);
await prisma.$disconnect();
