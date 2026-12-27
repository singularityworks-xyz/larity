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
