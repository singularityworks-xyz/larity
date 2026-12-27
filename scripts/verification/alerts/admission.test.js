import { expect, test } from "bun:test";
import { admissionSql } from "../../../infra/admission";
import { releaseId, render } from "../../../infra/platform";
import { fixtureEnv, passingFixture } from "../readiness-fixture.js";
import {
  groupedFixtureEnv as env,
  simulatedProofForTests,
} from "./admission-fixture.js";

const admit = (report) => admissionSql(JSON.stringify(report), env);

test("a signed release must bind alert mode and all deployed services must agree", () => {
  expect(releaseId(env)).not.toEqual(releaseId(fixtureEnv));
  expect(() => releaseId({ ...env, LIVE_ALERT_MODE: "shadow" })).toThrow();
  expect(() => releaseId({ ...env, LIVE_ALERT_MODE: "group" })).toThrow();
  expect(() =>
    releaseId({ ...env, DEEPGRAM_STREAM_LANGUAGE: "multi" })
  ).toThrow();
  expect(() => releaseId({ ...env, SPECULATIVE_ENABLED: "true" })).toThrow();
  expect(() =>
    releaseId({ ...env, TIER2_REASONING_EFFORT: "minimal" })
  ).toThrow();
  expect(() => releaseId({ ...env, LIVE_AI_PROVIDER: "" })).toThrow();
  for (const slot of ["shared", "realtime-a"]) {
    const applications = render(slot, env).items.filter(
      (i) => i.kind === "Deployment" && i.metadata.name !== "edge"
    );
    for (const app of applications) {
      const settings = Object.fromEntries(
        app.spec.template.spec.containers[0].env.map((k) => [k.name, k.value])
      );
      expect(settings).toMatchObject({
        LIVE_ALERT_MODE: "grouped",
        LIVE_AI_PROVIDER: "meta",
        DEEPGRAM_STREAM_LANGUAGE: "en",
        SPECULATIVE_ENABLED: "false",
        TIER2_REASONING_EFFORT: "low",
        DEEPGRAM_ENDPOINTING_MS: "180",
      });
    }
  }
  expect(() => admit(passingFixture())).toThrow();
});

test("grouped rollouts require a full provider hour and reconciled cost with no price cap", () => {
  const report = simulatedProofForTests();
  expect(admit(report)).toContain("capacity=5");
  expect(admit(simulatedProofForTests(100))).toContain("capacity=100");
  for (const change of [
    (r) => {
      r.realMeetingHours = 99;
    },
    (r) => {
      r.realConcurrentMeetings = 99;
    },
    (r) => {
      r.soak.seconds = 14_399;
    },
    (r) => {
      r.totalUsd = 10;
    },
    (r) => {
      r.billing.recovery = undefined;
    },
    (r) => {
      r.verified.billingReconciled = false;
    },
    (r) => {
      r.languages.en.profile = "simulated-providers";
    },
    (r) => {
      r.languages.en.clock = "websocket";
    },
    (r) => {
      r.languages.en.referenceLabelsSha256 = "d".repeat(64);
    },
    (r) => {
      r.languages.en.rooms.pop();
    },
    (r) => {
      r.languages.en.rooms[0] = r.languages.en.rooms[1];
    },
    (r) => {
      r.languages.en.rooms[0].startMs = 200;
      r.languages.en.rooms[0].endMs += 100;
    },
    (r) => {
      r.languages.en.rooms[0].samples[0].session = "foreign";
    },
    (r) => {
      for (const room of r.languages.en.rooms) {
        room.samples[0].expected.pop();
      }
    },
  ]) {
    const broken = structuredClone(report);
    change(broken);
    expect(() => admit(broken)).toThrow();
  }
});

test("recompute the nine targets from raw observations and reject one starved room, routing or withdrawal failure", () => {
  const report = simulatedProofForTests();
  for (const change of [
    (row) => {
      for (const r of row.renders) {
        r.renderedMs += 101;
      }
    },
    (row) => {
      for (const r of row.renders.slice(-2)) {
        r.renderedMs += 600;
      }
    },
    (row) => {
      row.renders.pop();
    },
    (row) => {
      row.renders.shift();
    },
    (row) => {
      row.renders.push({ ...row.renders[0], category: "other" });
    },
    (row) => {
      row.renders[0].recovered = true;
    },
    (row) => {
      row.renders[0].recipient = "other";
    },
    (row) => {
      row.renders[0].session = "another";
    },
    (row) => {
      row.renders.push(row.renders[0]);
    },
    (row) => {
      row.withdrawals[0].id = "wrong";
    },
    (row) => {
      row.withdrawals.pop();
    },
    (row) => {
      row.accounted--;
    },
    (row) => {
      row.missingRenderTimes = 1;
    },
    (row) => {
      row.renders[0].renderedMs = undefined;
    },
    (row) => {
      row.expected[0].critical = "true";
    },
    (row) => {
      row.renders[0].renderedMs = -1;
    },
  ]) {
    const changed = structuredClone(report);
    change(changed.languages.en.rooms[0].samples[0]);
    expect(() => admit(changed)).toThrow();
  }
});

test("nominally overlapping rooms still need evidence early and late, and shared labels cannot omit teammates", () => {
  const few = simulatedProofForTests(),
    missingView = simulatedProofForTests();
  for (const r of few.languages.en.rooms) {
    const sample = r.samples[0];
    for (const e of sample.expected) {
      e.speechEndMs = 3000;
    }
    for (const e of sample.renders) {
      e.renderedMs = 4000;
    }
  }
  expect(() => admit(few)).toThrow();
  for (const r of missingView.languages.en.rooms) {
    const sample = r.samples[0];
    sample.expected = sample.expected.filter((e) => e.recipient === "speaker");
    sample.renders = sample.renders.filter((e) => e.recipient === "speaker");
  }
  expect(() => admit(missingView)).toThrow();
});

test("an hour of overlap must cover the claimed duration and all scored speech", () => {
  const prior = simulatedProofForTests();
  prior.languages.en.rooms[0].startMs -= 100;
  const first = prior.languages.en.rooms[0].samples[0];
  first.expected[0].speechEndMs = 50;
  first.renders[0].renderedMs = 1450;
  expect(() => admit(prior)).toThrow();
  const extended = simulatedProofForTests();
  extended.sustainedSeconds = 7200;
  extended.realMeetingHours = 200;
  expect(() => admit(extended)).toThrow();
});

function proofWithExtraSamples() {
  const report = simulatedProofForTests();
  const room = report.languages.en.rooms[0];
  // Enough independent cases to keep an extra render above the 98% precision bar.
  for (let n = 1; n < 4; n++) {
    const copy = structuredClone(room.samples[0]);
    copy.id = `sample-${n}`;
    for (const event of [
      ...copy.renders,
      ...copy.expectedWithdrawals,
      ...copy.withdrawals,
    ]) {
      event.id += `-${n}`;
    }
    room.samples.push(copy);
  }
  expect(admit(report)).toContain("capacity=5");
  return report;
}

test("one private message to a teammate fails admission despite high aggregate precision", () => {
  const report = proofWithExtraSamples();
  const room = report.languages.en.rooms[0];
  room.samples[0].renders.push({
    id: "unexpected",
    session: room.session,
    category: "tone_warning",
    claim: "extra",
    recipient: "teammate",
    renderedMs: 40_000,
  });
  expect(() => admit(report)).toThrow();
});

test("withdrawal evidence must refer to an alert the same recipient saw", () => {
  const report = simulatedProofForTests();
  const row = report.languages.en.rooms[0].samples[0];
  for (const edit of [row.expectedWithdrawals[0], row.withdrawals[0]]) {
    edit.id = "never-delivered";
  }
  expect(() => admit(report)).toThrow();
});

test("a repeated trace cannot count the same displayed alert twice in a meeting", () => {
  const report = simulatedProofForTests();
  const room = report.languages.en.rooms[0];
  room.samples.push({
    ...structuredClone(room.samples[0]),
    id: "other-sample",
  });
  expect(() => admit(report)).toThrow();
});

test("declared viewers cannot be silently omitted or swapped from the signed audience", () => {
  const report = simulatedProofForTests();
  const room = report.languages.en.rooms[0];
  room.authorizedViewers = ["speaker", "teammate", "observer"];
  expect(() => admit(report)).toThrow();
  room.authorizedViewers = ["speaker", "observer"];
  expect(() => admit(report)).toThrow();
});

test("an authorization error with no matching expected claim still blocks release", () => {
  const report = proofWithExtraSamples();
  const room = report.languages.en.rooms[0];
  room.samples[0].renders.push({
    id: "unknown",
    session: room.session,
    category: "policy_violation",
    claim: "unexpected",
    recipient: "unauthorized",
    renderedMs: 40_000,
  });
  expect(() => admit(report)).toThrow();
});

test("an additional authorized teammate receives all shared warnings and corrections", () => {
  const report = simulatedProofForTests();
  const room = report.languages.en.rooms[0];
  room.authorizedViewers = ["speaker", "teammate", "observer"];
  const row = room.samples[0];
  for (const observations of [
    row.expected,
    row.renders,
    row.expectedWithdrawals,
    row.withdrawals,
  ]) {
    for (const item of observations.filter((e) => e.recipient === "teammate")) {
      observations.push({ ...item, recipient: "observer" });
    }
  }
  expect(admit(report)).toContain("capacity=5");
});
test("audience members must refer to the same warning and source timestamp", () => {
  const report = simulatedProofForTests();
  const row = report.languages.en.rooms[0].samples[0];
  row.expected[1].speechEndMs += 1;
  expect(() => admit(report)).toThrow();
  row.expected[1].speechEndMs -= 1;
  const teammate = row.renders.findLast((r) => r.recipient === "teammate");
  teammate.id = row.renders[0].id;
  row.renders[1].id = "different-id";
  row.withdrawals[1].id = "different-id";
  row.expectedWithdrawals[1].id = "different-id";
  expect(() => admit(report)).toThrow();
});

test("sign-off only permits the measured speech endpoint mode", () => {
  const enabled = { ...env, DEEPGRAM_CUE_ENDPOINTS: "true" };
  const disabled = { ...env, DEEPGRAM_CUE_ENDPOINTS: "false" };
  expect(releaseId(env)).toBe(releaseId(disabled));
  expect(releaseId(enabled)).not.toBe(releaseId(disabled));
  expect(() => releaseId({ ...env, DEEPGRAM_CUE_ENDPOINTS: "on" })).toThrow();
  const report = simulatedProofForTests();
  expect(() => admissionSql(JSON.stringify(report), enabled)).toThrow();
  report.release = releaseId(enabled);
  expect(admissionSql(JSON.stringify(report), enabled)).toContain("capacity=5");
  for (const slot of ["shared", "realtime-a"]) {
    for (const app of render(slot, enabled).items.filter(
      (i) => i.kind === "Deployment" && i.metadata.name !== "edge"
    )) {
      expect(app.spec.template.spec.containers[0].env).toContainEqual({
        name: "DEEPGRAM_CUE_ENDPOINTS",
        value: "true",
      });
    }
  }
});

test("a forced vector outage or an unspecified embedding profile cannot sign off a production release", () => {
  const report = simulatedProofForTests();
  report.languages.en.embeddingMode = "outage";
  expect(() => admit(report)).toThrow();
  report.languages.en.embeddingMode = undefined;
  expect(() => admit(report)).toThrow();
});
