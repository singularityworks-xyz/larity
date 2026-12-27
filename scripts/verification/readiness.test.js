import { expect, test } from "bun:test";
import { admissionSql } from "../../infra/admission";
import { fixtureEnv, passingFixture } from "./readiness-fixture";

test("admission requires release-specific proof and a cost ceiling", () => {
  const raw = JSON.stringify(passingFixture());
  expect(admissionSql(raw, fixtureEnv)).toContain("capacity=5");
  expect(() =>
    admissionSql(raw, { ...fixtureEnv, APPROVED_USD_PER_MEETING_HOUR: "" })
  ).toThrow();
  expect(() =>
    admissionSql(raw, {
      ...fixtureEnv,
      REALTIME_DIGEST: `sha256:${"c".repeat(64)}`,
    })
  ).toThrow();
  expect(admissionSql(null, {})).toContain("capacity=0");
});

test("rejects each missing gate and individual language regressions", () => {
  for (const key of Object.keys(passingFixture().verified)) {
    const report = passingFixture();
    delete report.verified[key];
    expect(() => admissionSql(JSON.stringify(report), fixtureEnv)).toThrow();
  }
  for (const key of ["en", "hi", "hinglish"]) {
    for (const patch of [
      { wrongRecipients: 1 },
      { timely: 359 },
      { correct: 379 },
      { negativeHours: 29 },
      { p95Ms: 1501 },
      { p50Ms: 801 },
      { positives: {} },
    ]) {
      const report = passingFixture();
      Object.assign(report.languages[key], patch);
      expect(() => admissionSql(JSON.stringify(report), fixtureEnv)).toThrow();
    }
  }
  for (const patch of [
    { capacity: 20 },
    { realMeetingHours: 0.0001 },
    { sustainedSeconds: 2 },
    { totalUsd: 11 },
    { totalUsd: 0 },
    { lostAudio: 1 },
    { soak: {} },
    { maxPurgeSeconds: 10_801 },
    { lostEdits: 1 },
    { availability: 0.998 },
    { realConcurrentUsers: 74 },
  ]) {
    expect(() =>
      admissionSql(
        JSON.stringify({ ...passingFixture(), ...patch }),
        fixtureEnv
      )
    ).toThrow();
  }
});
