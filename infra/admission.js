import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { alertProfile } from "../packages/db/src/alert-profile";
import { validateGroupedTransport } from "../scripts/verification/transport-evidence.js";
import { validateLiveAlerts } from "./alert-evidence";
import { releaseId } from "./platform";

const cohorts = [0, 5, 10, 25, 50, 100];
const digest = /^[a-f0-9]{64}$/;
function count(value, min = 0) {
  assert(
    Number.isSafeInteger(value) && value >= min,
    "Missing or invalid count"
  );
  return value;
}
function bounded(value, min, max) {
  assert(
    Number.isFinite(value) && value >= min && value <= max,
    "Missing or out of range measurement"
  );
  return value;
}
function language(metrics) {
  let timelyByCategory = 0;
  const opportunities = [
    "policy",
    "commitment",
    "risk",
    "contradiction",
  ].reduce((sum, c) => {
    const total = count(metrics.positives[c], 100);
    const hits = count(metrics.timelyByCategory[c]);
    assert(
      hits <= total && hits / total >= 0.9,
      "Insufficient category recall"
    );
    timelyByCategory += hits;
    return sum + total;
  }, 0);
  const rendered = count(metrics.rendered, 1);
  const correct = count(metrics.correct);
  const timely = count(metrics.timely);
  assert.equal(timely, timelyByCategory);
  assert(timely <= correct && correct <= Math.min(opportunities, rendered));
  assert(
    correct / rendered >= 0.95 && timely / opportunities >= 0.9,
    "Insufficient precision or timely recall"
  );
  assert(
    (rendered - correct) /
      bounded(metrics.negativeHours, 30, Number.MAX_SAFE_INTEGER) <
      1,
    "Too many false alerts per hour"
  );
  const median = bounded(metrics.p50Ms, 0, 800);
  bounded(metrics.p95Ms, median, 1500);
  assert.equal(metrics.wrongRecipients, 0);
}

function validate(report, release, env) {
  const grouped = env.LIVE_ALERT_MODE === "grouped";
  const windowSeconds = Number(env.APPROVED_COHORT_SECONDS);
  assert(digest.test(release) && typeof release === "string");
  assert.equal(report.release, release);
  assert.equal(report.region, "asia-south1");
  assert(
    digest.test(report.artifactSha256) &&
      typeof report.artifactSha256 === "string"
  );
  assert(cohorts.includes(report.capacity) && report.capacity > 0);
  for (const key of [
    "windows",
    "linux",
    "macos",
    "signatures",
    "regionalFailover",
    "restore",
    "rollback",
    "providerQuota",
    "blindedHoldout",
    "desktopRender",
    "billingReconciled",
  ]) {
    assert.equal(report.verified[key], true, key);
  }
  if (grouped) {
    assert.deepEqual(
      report.languages.en.alertProfile,
      alertProfile(env),
      "Unverified alert profile"
    );
    validateLiveAlerts(report);
  } else {
    for (const key of ["en", "hi", "hinglish"]) {
      language(report.languages[key]);
    }
  }
  bounded(report.availability, 0.999, 1);
  bounded(report.maxPurgeSeconds, 0, 10_800);
  for (const key of [
    "lostEdits",
    "lostAudio",
    "wrongRecipients",
    "unreportedGaps",
    "overdueJobs",
  ]) {
    assert.equal(report[key], 0, key);
  }
  assert.equal(report.soak.meetings, 100);
  assert.equal(report.soak.sockets, 1500);
  assert.equal(report.soak.failures, 0);
  assert.equal(report.soak.overloadRecovered, true);
  count(report.soak.seconds, 14_400);
  if (grouped) {
    validateGroupedTransport(report.soak);
  }
  const proofCapacity = grouped ? 100 : report.capacity;
  count(
    report.sustainedSeconds,
    Math.max(grouped ? 3600 : 1, count(windowSeconds, 1))
  );
  const hours = bounded(
    report.realMeetingHours,
    (report.sustainedSeconds * proofCapacity) / 3600,
    Number.MAX_SAFE_INTEGER
  );
  if (!grouped) {
    const budget = Number(env.APPROVED_USD_PER_MEETING_HOUR);
    assert(
      Number.isFinite(budget) && budget > 0,
      "Set the approved USD per meeting hour budget"
    );
    bounded(report.totalUsd, Number.MIN_VALUE, hours * budget);
  }
  assert.equal(report.realConcurrentMeetings, proofCapacity);
  assert.equal(report.realConcurrentUsers, proofCapacity * 15);
}

const lock = "BEGIN; SELECT pg_advisory_xact_lock(731013,1);";

export function stopAlertSql() {
  return `${lock}
 UPDATE meeting_admission SET capacity=0 WHERE id=1;
 UPDATE meeting_runtimes SET "alertsStopped"=true
 WHERE state IN ('LIVE','DRAINING') AND NOT "alertsStopped";
 COMMIT;`;
}

export function admissionSql(raw, env) {
  if (raw === null) {
    return `${lock} UPDATE meeting_admission SET capacity=0 WHERE id=1; COMMIT;`;
  }
  const report = JSON.parse(raw);
  const release = releaseId(env);
  validate(report, release, env);
  const hash = createHash("sha256").update(raw).digest("hex");
  const previous = cohorts[cohorts.indexOf(report.capacity) - 1];
  return `${lock}
 DO $$ BEGIN
 UPDATE meeting_admission SET capacity=${report.capacity}, release='${release}', evidence='${hash}'
 WHERE id=1 AND (capacity=0 AND ${previous}=0 OR
 (release='${release}' AND capacity IN (${previous},${report.capacity})));
 IF NOT FOUND THEN RAISE EXCEPTION 'Wrong release or skipped admission cohort'; END IF;
 END $$; COMMIT;`;
}

async function verifyArchive(path, expected) {
  assert(path, "Supply the private evidence archive");
  const info = statSync(path);
  assert(info.isFile() && info.size > 0, "Evidence must be a nonempty file");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
  assert.equal(hash.digest("hex"), expected, "Wrong evidence archive");
}
if (import.meta.main) {
  const path = process.argv[2];
  if (path === "id") {
    console.log(releaseId(process.env));
  } else if (path === "stop-alerts") {
    console.log(stopAlertSql());
  } else if (path === "pause") {
    console.log(admissionSql(null, process.env));
  } else {
    const keyring = process.env.ADMISSION_APPROVER_KEYRING;
    assert(
      keyring && isAbsolute(keyring),
      "Provide the trusted approver keyring path"
    );
    const raw = readFileSync(path, "utf8");
    execFileSync("gpgv", ["--keyring", keyring, "--", `${path}.sig`, "-"], {
      input: raw,
    });
    const sql = admissionSql(raw, process.env);
    await verifyArchive(process.argv[3], JSON.parse(raw).artifactSha256);
    console.log(sql);
  }
}
