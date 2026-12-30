import { expect, test } from "bun:test";
import { admissionSql } from "../../../infra/admission";
import { releaseId, render } from "../../../infra/platform";
import { fixtureEnv, passingFixture } from "../readiness-fixture.js";
import {
  groupedFixtureEnv as env,
  freezeSyntheticWorkload,
  simulateArtifacts,
  simulatedProofForTests,
} from "./admission-fixture.js";
import { labelsDigest } from "./holdout.js";
import { scoreLive } from "./score.js";
import { workloadDigest } from "./workload.js";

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
      r.languages.en.rooms[0].startMs += 100;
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

test("recompute the release targets from raw observations and reject one starved room, routing or withdrawal failure", () => {
  const report = simulatedProofForTests();
  for (const change of [
    (row) => {
      for (const r of row.renders) {
        r.renderedMs += 101;
      }
    },
    (row) => {
      for (const r of row.renders.slice(-2)) {
        r.renderedMs = r.usefulUntilMs + 1;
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

function proofWithExtraSamples(copies = 4) {
  const report = simulatedProofForTests();
  const room = report.languages.en.rooms[0];
  // Enough independent cases to keep an extra render above the 98% precision bar.
  for (let n = 1; n < copies; n++) {
    const copy = structuredClone(room.samples[0]);
    copy.id = `sample-${n}`;
    for (const event of [
      ...copy.renders,
      ...copy.expectedWithdrawals,
      ...copy.withdrawals,
    ]) {
      event.id += `-${n}`;
    }
    for (const risk of copy.expected) {
      if (risk.alertId) {
        risk.alertId += `-${n}`;
      }
    }
    for (const turn of copy.turns) {
      turn.id += `-${n}`;
    }
    for (const event of [
      ...copy.expected,
      ...copy.renders,
      ...copy.expectedWithdrawals,
      ...copy.withdrawals,
    ]) {
      event.turnId += `-${n}`;
    }
    for (const item of copy.charges) {
      item.id += `-${n}`;
      item.usd = 0;
    }
    room.samples.push(copy);
  }
  freezeSyntheticWorkload(report);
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
    turnId: "t0",
    recipient: "teammate",
    reasonBox: { width: 180, height: 36, visibleWidth: 180, visibleHeight: 36 },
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

test("a duplicate unlabeled warning cannot evade admission by changing IDs", () => {
  const report = proofWithExtraSamples(9);
  const { samples } = report.languages.en.rooms[0];
  const { renders } = samples[0];
  const extra = {
    ...renders.find((r) => r.category === "tone_warning"),
    claim: "extra",
    id: "unexpected",
  };
  renders.push(extra);
  simulateArtifacts(report.languages.en.rooms[0]);
  expect(admit(report)).toContain("capacity=5");
  renders.push({ ...extra, id: "retry" });
  expect(scoreLive(samples).issueQuality.precision).toBe(108 / 110);
  expect(() => admit(report)).toThrow("Multiple IDs for one warning");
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
    turnId: "t0",
    recipient: "unauthorized",
    reasonBox: { width: 180, height: 36, visibleWidth: 180, visibleHeight: 36 },
    renderedMs: 40_000,
  });
  expect(() => admit(report)).toThrow();
});

function addViewer(room, recipient) {
  room.authorizedViewers.push(recipient);
  for (const row of room.samples) {
    for (const observations of [
      row.expected,
      row.renders,
      row.expectedWithdrawals,
      row.withdrawals,
    ]) {
      for (const item of observations.filter(
        (e) => e.recipient === "teammate"
      )) {
        observations.push({ ...item, recipient });
      }
    }
  }
}

function dropViewer(room) {
  const recipient = room.authorizedViewers.pop();
  for (const row of room.samples) {
    for (const collection of [
      "expected",
      "renders",
      "expectedWithdrawals",
      "withdrawals",
    ]) {
      row[collection] = row[collection].filter(
        (e) => e.recipient !== recipient
      );
    }
  }
}

test("an additional authorized teammate receives all shared warnings and corrections", () => {
  const report = simulatedProofForTests();
  dropViewer(report.languages.en.rooms[1]);
  addViewer(report.languages.en.rooms[0], "observer");
  freezeSyntheticWorkload(report);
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
  expect(() => admissionSql(JSON.stringify(report), enabled)).toThrow(
    "alert profile"
  );
  report.languages.en.alertProfile.transitions = true;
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

test("fast viewers cannot mask a late display for a shared issue", () => {
  const report = simulatedProofForTests();
  const { samples } = report.languages.en.rooms[0];
  samples[0].renders.at(-1).renderedMs += 1400;
  expect(scoreLive(samples)).toMatchObject({
    p95: 1400,
    issues: { p95: 2800 },
  });
  expect(admit(report)).toContain("capacity=5");
});

test("one missed or recovered recipient keeps the entire warning out of live issue recall", () => {
  const report = simulatedProofForTests();
  const room = report.languages.en.rooms[0];
  expect(admit(report)).toContain("capacity=5");
  const { renders } = room.samples[0];
  renders.at(-1).recovered = true;
  expect(scoreLive(room.samples).recall).toBeGreaterThan(0.99);
  expect(scoreLive(room.samples).issueQuality.recall).toBe(11 / 12);
  expect(() => admit(report)).toThrow();
  renders.pop();
  expect(() => admit(report)).toThrow();
});

test("critical issue recall remains independent of recipient count", () => {
  const report = proofWithExtraSamples(8);
  const room = report.languages.en.rooms[0];
  room.samples[0].renders[0].recovered = true;
  const result = scoreLive(room.samples);
  expect(result.criticalRecall).toBeGreaterThan(0.99);
  expect(result.issueQuality.criticalRecall).toBe(7 / 8);
  expect(result.issues.delivered / result.issues.expected).toBeGreaterThan(
    0.98
  );
  expect(() => admit(report)).toThrow();
});

test("a wrong personal warning counts once against distinct alert precision", () => {
  const report = proofWithExtraSamples();
  const room = report.languages.en.rooms[0];
  room.samples[0].renders.push({
    id: "unexpected",
    session: room.session,
    category: "tone_warning",
    claim: "extra",
    turnId: "t0",
    recipient: "speaker",
    reasonBox: { width: 180, height: 36, visibleWidth: 180, visibleHeight: 36 },
    renderedMs: 40_000,
  });
  expect(scoreLive(room.samples).precision).toBeGreaterThan(0.98);
  expect(scoreLive(room.samples).issueQuality.precision).toBe(48 / 49);
  expect(() => admit(report)).toThrow();
});

test("unknown spend or unresolved errors cannot certify a grouped release", () => {
  const report = simulatedProofForTests();
  const row = report.languages.en.rooms[0].samples[0];
  row.charges.push(null);
  expect(() => admit(report)).toThrow();
  row.charges.pop();
  row.errors.push("delivery_failed");
  expect(() => admit(report)).toThrow();
});

test("one shared correction cannot leave a display active or repeat the same withdrawal label", () => {
  const report = simulatedProofForTests();
  const row = report.languages.en.rooms[0].samples[0];
  row.expectedWithdrawals.push({ ...row.expectedWithdrawals[0] });
  expect(() => admit(report)).toThrow();
  row.expectedWithdrawals = row.expectedWithdrawals.slice(0, -2);
  row.withdrawals.pop();
  expect(() => admit(report)).toThrow();
});

test("recovery remains a live miss even when independent observations meet every threshold", () => {
  const report = proofWithExtraSamples(6);
  const room = report.languages.en.rooms[0];
  room.samples[0].renders.at(-1).recovered = true;
  expect(scoreLive(room.samples)).toMatchObject({
    eligible: true,
    recovered: 1,
    issues: { delivered: 71, expected: 72 },
    issueQuality: { recall: 71 / 72, criticalRecall: 1 },
  });
  expect(admit(report)).toContain("capacity=5");
});

test("a recovered viewer must see the same shared alert ID as live viewers", () => {
  const report = proofWithExtraSamples(9);
  const { samples } = report.languages.en.rooms[0];
  const last = samples[0].renders.at(-1);
  last.recovered = true;
  last.id = "other";
  expect(scoreLive(samples).issueQuality.precision).toBe(107 / 109);
  expect(() => admit(report)).toThrow("Multiple IDs for one warning");
});

test("known sample charges cannot exceed reconciled spend", () => {
  const report = simulatedProofForTests();
  report.languages.en.rooms[0].samples[0].charges[0].usd = report.totalUsd + 1;
  expect(() => admit(report)).toThrow();
});

test("viewer and meeting-hour claims must match the rooms that actually ran", () => {
  const report = simulatedProofForTests();
  report.realMeetingHours++;
  expect(() => admit(report)).toThrow();
  report.realMeetingHours--;
  dropViewer(report.languages.en.rooms[0]);
  expect(() => admit(report)).toThrow();
});

test("each evaluation is backed by a unique completed canonical turn", () => {
  for (const change of [
    (row) => {
      row.evaluations = 1;
      row.accounted = 1;
    },
    (row) => {
      row.turns[0].id = row.turns[1].id;
    },
    (row) => {
      row.turns[0].channel = 2;
    },
    (row) => {
      row.turns[0].state = "unresolved";
    },
    (row) => {
      row.turns[0].state = "recovered";
    },
    (row) => {
      row.turns[0].state = "filtered";
    },
    (row) => {
      row.turns[0].speakerId = " ";
    },
    (row) => {
      row.turns[0].startMs = 3001;
    },
    (row) => {
      row.turns[0].endMs = 2999;
    },
    (row) => {
      row.expected[0].turnId = "missing";
    },
    (row) => {
      row.renders[0].turnId = "t1";
    },
    (row) => {
      row.renders[0].renderedMs = 3_600_001;
    },
    (row) => {
      row.turns.find((t) => t.id === "t2").speakerId = "teammate";
    },
  ]) {
    const report = simulatedProofForTests();
    change(report.languages.en.rooms[0].samples[0]);
    expect(() => admit(report)).toThrow();
  }
});

test("correction receipts need the exact canonical correction, recipient and a previous display", () => {
  for (const change of [
    (row) => {
      row.withdrawals[0].turnId = "t0";
    },
    (row) => {
      row.withdrawals[0].withdrawnMs = undefined;
    },
    (row) => {
      row.withdrawals[0].withdrawnMs = 8999;
    },
    (row) => {
      row.withdrawals[0].withdrawnMs = 3_600_001;
    },
    (row) => {
      row.expectedWithdrawals[0].speechEndMs = 9001;
    },
    (row) => {
      row.turns.at(-1).speakerId = "teammate";
    },
    (row) => {
      row.turns.at(-1).channel = 1;
    },
    (row) => {
      row.turns.at(-1).endMs = 8999;
    },
    (row) => {
      row.renders[0].renderedMs = 9500;
    },
    (row) => {
      const id = row.renders.find((r) => r.category === "information_risk").id;
      for (const item of [...row.expectedWithdrawals, ...row.withdrawals]) {
        item.id = id;
      }
      Object.assign(row.turns.at(-1), { startMs: 310_000, endMs: 312_000 });
      for (const w of row.expectedWithdrawals) {
        w.speechEndMs = 311_000;
      }
      for (const w of row.withdrawals) {
        w.withdrawnMs = 312_400;
      }
    },
  ]) {
    const report = simulatedProofForTests();
    change(report.languages.en.rooms[0].samples[0]);
    expect(() => admit(report)).toThrow();
  }
});

test("one missed required category cannot be hidden behind strong aggregate scores", () => {
  const report = proofWithExtraSamples();
  const { samples } = report.languages.en.rooms[0];
  for (const [i, row] of samples.entries()) {
    row.renders = row.renders.filter((r) => r.category !== "tone_warning");
    if (i) {
      row.expected = row.expected.filter((r) => r.category !== "tone_warning");
    }
  }
  expect(scoreLive(samples).eligible).toBe(true);
  expect(() => admit(report)).toThrow();
});

test("a custom guardrail requires nonblank identifiers and a verified delivery", () => {
  const report = simulatedProofForTests();
  for (const { samples } of report.languages.en.rooms) {
    for (const row of samples) {
      for (const r of [...row.expected, ...row.renders]) {
        if (r.ruleId) {
          r.ruleId = " ";
        }
      }
    }
  }
  expect(() => admit(report)).toThrow();
});

test("unique metered items must balance by type and in total, even for free usage", () => {
  for (const change of [
    (row) => {
      row.charges = [];
    },
    (row) => {
      row.charges[0].id = "test-1-transcription";
    },
    (row) => {
      row.charges[0].kind = "unknown";
    },
    (row) => {
      row.charges[0].usd -= 0.01;
    },
    (row) => {
      row.charges[0].usd -= 0.01;
      row.charges[1].usd += 0.01;
    },
  ]) {
    const report = simulatedProofForTests();
    change(report.languages.en.rooms[0].samples[0]);
    expect(() => admit(report)).toThrow();
  }
  const report = simulatedProofForTests();
  report.billing.transcription += 0.002;
  report.totalUsd += 0.002;
  expect(admit(report)).toContain("capacity=5");
  for (const room of report.languages.en.rooms) {
    for (const item of room.samples[0].charges) {
      item.usd = 0;
      report.billing[item.kind] = 0;
    }
  }
  report.totalUsd = 0.001;
  expect(() => admit(report)).toThrow();
  report.totalUsd = 0;
  expect(admit(report)).toContain("capacity=5");
  for (const room of report.languages.en.rooms) {
    room.samples[0].charges.pop();
  }
  expect(() => admit(report)).toThrow();
});

function privateRevision() {
  const report = simulatedProofForTests();
  const { samples, session, authorizedViewers } = report.languages.en.rooms[0];
  const row = samples[0];
  const original = row.renders.find((r) => r.category === "self_contradiction");
  row.expected.find((r) => r.category === "self_contradiction").alertId =
    original.id;
  const edit = row.turns.pop();
  Object.assign(edit, { startMs: 607_000, endMs: 609_200 });
  row.evaluations--;
  row.accounted--;
  row.withdrawals = [];
  row.expectedWithdrawals = [];
  const personal = {
    turnId: edit.id,
    speechEndMs: 609_000,
    severity: "high",
    evidenceId: "edit",
    usefulUntilMs: 615_000,
    critical: false,
    category: "risky_commitment",
    claim: "revised",
    recipient: "speaker",
    replacesId: original.id,
  };
  const expected = [
    personal,
    ...authorizedViewers.map((recipient) => ({
      turnId: edit.id,
      speechEndMs: 609_000,
      severity: "high",
      evidenceId: "edit",
      usefulUntilMs: 615_000,
      critical: false,
      category: "scope_creep",
      claim: "other",
      recipient,
    })),
  ];
  const target = { id: original.id, recipient: "speaker", turnId: edit.id };
  samples.unshift({
    session,
    id: "private-edit",
    turns: [edit],
    evaluations: 1,
    accounted: 1,
    errors: [],
    missingRenderTimes: 0,
    charges: [{ id: "zero", kind: "classifier", usd: 0 }],
    expected,
    renders: expected.map((e) => ({
      ...e,
      session,
      id: e.claim,
      reasonBox: {
        width: 180,
        height: 36,
        visibleWidth: 180,
        visibleHeight: 36,
      },
      renderedMs: 610_400,
    })),
    expectedWithdrawals: [{ ...target, speechEndMs: 609_000 }],
    withdrawals: [{ ...target, session, withdrawnMs: 610_500 }],
  });
  freezeSyntheticWorkload(report);
  return report;
}

test("the new warning and an independent shared issue may precede a cross-sample withdrawal", () => {
  const report = privateRevision();
  expect(admit(report)).toContain("capacity=5");
  const row = report.languages.en.rooms[0].samples[0];
  for (const risk of [...row.expected, ...row.renders]) {
    if (risk.claim === "other") {
      risk.replacesId = row.expected[0].replacesId;
    }
  }
  expect(() => admit(report)).toThrow();
});

test("a withdrawn warning needs every labeled replacement display", () => {
  const report = proofWithExtraSamples(5);
  const { samples } = report.languages.en.rooms[0];
  const row = samples[0];
  const replacements = row.expectedWithdrawals.map(({ id, ...cue }) => ({
    ...cue,
    severity: "high",
    evidenceId: "edit",
    usefulUntilMs: 15_000,
    replacesId: id,
    category: "scope_creep",
    claim: "revised",
    critical: false,
  }));
  row.expected.push(...replacements);
  freezeSyntheticWorkload(report);
  expect(() => admit(report)).toThrow("Missing replacement display");
  for (const risk of replacements) {
    row.renders.push({
      ...risk,
      session: row.session,
      id: "replacement",
      reasonBox: {
        width: 180,
        height: 36,
        visibleWidth: 180,
        visibleHeight: 36,
      },
      renderedMs: 9600,
    });
  }
  simulateArtifacts(report.languages.en.rooms[0]);
  expect(admit(report)).toContain("capacity=5");
  row.renders.pop();
  expect(scoreLive(samples).issueQuality.precision).toBe(60 / 61);
  expect(() => admit(report)).toThrow("Missing replacement display");
});

test("a private replacement requires a named original, exact trigger and viewer", () => {
  for (const change of [
    (row) => {
      row.renders[0].replacesId = undefined;
    },
    (row) => {
      row.expected[0].replacesId = undefined;
    },
    (row) => {
      row.expected[0].replacesId = "unknown";
      row.renders[0].replacesId = "unknown";
    },
    (row) => {
      row.expected[0].speechEndMs -= 1;
    },
    (row) => {
      row.expectedWithdrawals[0].recipient = "teammate";
      row.withdrawals[0].recipient = "teammate";
    },
  ]) {
    const report = privateRevision();
    change(report.languages.en.rooms[0].samples[0]);
    expect(() => admit(report)).toThrow();
  }
});

test("each sample has explicit itemization and no billing category is silently dropped", () => {
  const report = privateRevision();
  report.languages.en.rooms[0].samples[0].charges = [];
  expect(() => admit(report)).toThrow();
  const extra = simulatedProofForTests();
  extra.billing.other = 3;
  expect(() => admit(extra)).toThrow();
});

test("a custom rule must actually reach its complete audience", () => {
  const report = proofWithExtraSamples();
  for (const { samples } of report.languages.en.rooms) {
    for (const row of samples) {
      for (const event of [...row.expected, ...row.renders]) {
        event.ruleId = undefined;
      }
    }
  }
  const { samples } = report.languages.en.rooms[0];
  const row = samples[0];
  row.expected.find((e) => e.category === "tone_warning").ruleId = "custom";
  row.renders = row.renders.filter((r) => r.category !== "tone_warning");
  expect(scoreLive(samples).eligible).toBe(true);
  expect(() => admit(report)).toThrow();
});

test("a malformed category cannot disguise a private display as a shared event", () => {
  const report = proofWithExtraSamples(5);
  const { samples, session } = report.languages.en.rooms[0];
  samples[0].renders.push({
    session,
    id: "misclassified",
    turnId: "t0",
    claim: "wrong",
    category: ["tone_warning"],
    recipient: "teammate",
    reasonBox: { width: 180, height: 36, visibleWidth: 180, visibleHeight: 36 },
    renderedMs: 4100,
  });
  expect(scoreLive(samples).eligible).toBe(true);
  expect(() => admit(report)).toThrow();
});

test("a display cannot precede its final trigger turn even when the risk phrase ended earlier", () => {
  const report = simulatedProofForTests();
  const row = report.languages.en.rooms[0].samples[0];
  row.turns[0].endMs = 5100;
  expect(row.expected[0].speechEndMs).toBe(3000);
  expect(row.renders[0].renderedMs).toBe(4400);
  expect(() => admit(report)).toThrow();
});

test("a withdrawal cannot precede its final correction turn", () => {
  const report = simulatedProofForTests();
  const row = report.languages.en.rooms[0].samples[0];
  row.turns.at(-1).endMs = 10_000;
  expect(row.expectedWithdrawals[0].speechEndMs).toBe(9000);
  expect(row.withdrawals[0].withdrawnMs).toBe(9400);
  expect(() => admit(report)).toThrow();
});

test("a stale first display after the final correction fails even before withdrawal", () => {
  const report = proofWithExtraSamples();
  const { samples } = report.languages.en.rooms[0];
  const row = samples[0];
  const original = row.renders[0];
  original.renderedMs = row.turns.at(-1).endMs + 0.5;
  expect(admit(report)).toContain("capacity=5");
  original.renderedMs = row.withdrawals[0].withdrawnMs - 50;
  expect(scoreLive(samples).issues.p95).toBe(1400);
  expect(() => admit(report)).toThrow("Stale display after correction");
});

test("allow source rounding and concurrent speech on another turn without moving the cue clock", () => {
  const report = simulatedProofForTests();
  const { samples } = report.languages.en.rooms[0];
  const row = samples[0];
  row.turns[0].endMs = 4400.5;
  row.turns.at(-1).endMs = 9400.5;
  row.turns.push({
    id: "other",
    speakerId: "teammate",
    channel: 1,
    startMs: 2000,
    endMs: 10_000,
    state: "complete",
  });
  row.evaluations++;
  row.accounted++;
  freezeSyntheticWorkload(report);
  expect(admit(report)).toContain("capacity=5");
  expect(scoreLive(samples).issues.p95).toBe(1400);
  row.renders[0].renderedMs = 5000;
  expect(scoreLive(samples).issues.p95).toBe(2000);
  expect(admit(report)).toContain("capacity=5");
});

test("grouped admission needs the matching four-hour transport run and replay", () => {
  const report = simulatedProofForTests();
  const { soak } = report;
  expect(admit(report)).toContain("capacity=5");
  for (const changed of [
    { transport: "redis" },
    { elapsedMs: 14_399_999 },
    { elapsedMs: 15_120_001 },
    { audioFrames: soak.audioFrames - 1 },
    { vad: 0 },
    { sharedDeliveries: 0, receipts: soak.deliveries },
    { deliveries: 0, receipts: soak.sharedDeliveries },
    { receipts: soak.receipts - 1 },
    { receiptFailures: 1 },
    { withheld: 1 },
    { drainMs: 3001 },
    { maxLagMs: 1501 },
    { publishToPersonalSocketP95Ms: 801 },
    { segments: 0, replay: { ...soak.replay, objects: 0 } },
    { replay: undefined },
    { replay: { ...soak.replay, objects: soak.segments - 1 } },
    { replay: { ...soak.replay, bytes: soak.logicalPcmBytes - 1 } },
    { logicalPcmBytes: 0, replay: { ...soak.replay, bytes: 0 } },
  ]) {
    expect(() => admit({ ...report, soak: { ...soak, ...changed } })).toThrow();
  }
});

test("two synchronized channels per meeting can add at most one segment each", () => {
  const report = simulatedProofForTests();
  const { soak } = report;
  const accept = (segments) =>
    admit({
      ...report,
      soak: {
        ...soak,
        segments,
        replay: { ...soak.replay, objects: segments },
      },
    });
  for (const n of [703_200, 703_266, 703_400]) {
    expect(() => accept(n)).not.toThrow();
  }
  for (const n of [703_198, 703_201, 703_401, 703_402, soak.audioFrames]) {
    expect(() => accept(n)).toThrow();
  }
});

test("the transport proof can include exactly one deliberate receipt retry", () => {
  const report = simulatedProofForTests();
  Object.assign(report.soak, {
    skippedReceipt: true,
    receiptTimeouts: 1,
    retryPackets: 1,
  });
  expect(admit(report)).toContain("capacity=5");
  report.soak.retryPackets = 2;
  expect(() => admit(report)).toThrow();
});

test("billing reconciliation rejects a half-cent mismatch even near a binary rounding boundary", () => {
  const report = simulatedProofForTests();
  report.totalUsd = 129.005;
  expect(() => admit(report)).toThrow("Unreconciled test spend");
  report.totalUsd = 129.004_99;
  expect(() => admit(report)).not.toThrow();
});

test("grouped release requires reviewed evidence, severity and a useful deadline", () => {
  for (const key of ["evidenceId", "severity", "usefulUntilMs"]) {
    const report = simulatedProofForTests();
    const row = report.languages.en.rooms[0].samples[0];
    for (const risk of row.expected) {
      delete risk[key];
    }
    expect(() => admit(report)).toThrow("Incomplete adjudication");
  }
});
test("one team warning must share one adjudication across recipients", () => {
  const report = simulatedProofForTests();
  const row = report.languages.en.rooms[0].samples[0];
  const event = row.expected.find((e) => e.recipient === "teammate");
  event.evidenceId = "different";
  row.renders.find((e) => e.recipient === "teammate").evidenceId = "different";
  expect(() => admit(report)).toThrow("Inconsistent adjudication");
});

test("matching digest strings cannot certify a different reviewed workload", () => {
  const report = simulatedProofForTests();
  const en = report.languages.en;
  en.labelsSha256 = "a".repeat(64);
  en.referenceLabelsSha256 = en.labelsSha256;
  expect(() => admit(report)).toThrow("Reviewed workload changed");
});

test("coordinated changes to expected and observed evidence still invalidate review", () => {
  for (const change of [
    (room) => {
      room.sourceSha256 = "e".repeat(64);
    },
    (room) => {
      room.samples[0].turns[0].startMs += 1;
    },
    (room) => {
      for (const e of room.samples[0].expectedWithdrawals) {
        e.speechEndMs += 1;
      }
    },
    (room) => {
      for (const e of room.samples[0].expected) {
        e.usefulUntilMs += 1;
      }
    },
    (room) => {
      const row = room.samples[0];
      for (const e of [...row.expected, ...row.renders]) {
        e.evidenceId = "edited";
      }
    },
  ]) {
    const report = simulatedProofForTests();
    change(report.languages.en.rooms[0]);
    expect(() => admit(report)).toThrow("Reviewed workload changed");
  }
});

test("a reviewed recording digest is mandatory and measured latency can vary", () => {
  const report = simulatedProofForTests();
  const room = report.languages.en.rooms[0];
  room.samples[0].renders[0].renderedMs += 5;
  expect(admit(report)).toContain("capacity=5");
  room.sourceSha256 = undefined;
  expect(() => admit(report)).toThrow("Missing workload source digest");
});

test("grouped admission requires full reason visibility for each viewer", () => {
  const report = simulatedProofForTests();
  const sample = report.languages.en.rooms[0].samples[0];
  const render = sample.renders.find((r) => r.recipient === "teammate");
  expect(render).toBeDefined();
  for (const reasonBox of [
    undefined,
    true,
    { width: 120, height: 16, visibleWidth: 120, visibleHeight: 0 },
    { width: 120, height: 16, visibleWidth: 115, visibleHeight: 16 },
    { width: 120, height: 16, visibleWidth: 121, visibleHeight: 16 },
  ]) {
    render.reasonBox = reasonBox;
    expect(() => admit(report)).toThrow("reason visibility");
  }
  render.reasonBox = {
    width: 120,
    height: 16,
    visibleWidth: 119,
    visibleHeight: 15,
  };
  expect(admit(report)).toContain("capacity=5");
});

test("grouped admission cannot substitute a blinded review flag for observations", () => {
  const report = simulatedProofForTests();
  report.languages.en.holdout = undefined;
  expect(() => admit(report)).toThrow("Missing independent holdout");
});

test("grouped admission recomputes independent support from frozen labels and live results", () => {
  const report = simulatedProofForTests();
  const { holdout } = report.languages.en;
  const rows = holdout.meetings;
  const representative = rows.filter((r) => r.partition === "representative");
  const challenges = rows.filter((r) => r.partition === "challenge");
  expect(admit(report)).toContain("capacity=5");
  const first = representative[0].samples[0];
  first.expected[0].claim = "changed";
  expect(() => admit(report)).toThrow("Labels or partition changed");
  first.expected[0].claim = first.renders[0].claim;
  first.errors.push("timeout");
  expect(() => admit(report)).toThrow("representative");
  first.errors.pop();
  const freeze = () => {
    holdout.labelsSha256 = labelsDigest(rows);
  };
  for (const r of challenges) {
    r.speakers.push("common");
  }
  freeze();
  expect(() => admit(report)).toThrow("challenge");
  for (const r of challenges) {
    r.speakers.pop();
  }
  for (const r of representative) {
    r.samples = r.samples.slice(0, 1);
  }
  freeze();
  expect(() => admit(report)).toThrow("representative");
});

test("grouped admission needs development groups even with a valid holdout digest", () => {
  const report = simulatedProofForTests();
  const { holdout } = report.languages.en;
  holdout.meetings = holdout.meetings.filter(
    (r) => r.partition !== "development"
  );
  holdout.labelsSha256 = labelsDigest(holdout.meetings);
  expect(() => admit(report)).toThrow("Missing development groups");
});

test("the required issue tail still includes recovered misses without blocking on two seconds", () => {
  const report = proofWithExtraSamples(6);
  const { samples } = report.languages.en.rooms[0];
  samples[0].renders.at(-1).recovered = true;
  for (const row of samples.slice(1, 4)) {
    row.renders.at(-1).renderedMs += 600;
  }
  const score = scoreLive(samples);
  expect(score.issues).toMatchObject({
    expected: 72,
    delivered: 71,
    underTwoSeconds: 68,
    p95: 1400,
  });
  expect(score.issueQuality.recall).toBeGreaterThan(0.97);
  expect(score.eligible).toBe(true);
  expect(score.requiredLatency.p95).toBe(1400);
  expect(score.issues.requiredLatency.p95).toBe(2000);
  expect(admit(report)).toContain("capacity=5");
  for (const row of samples.slice(1, 4)) {
    row.renders.at(-1).renderedMs += 500;
  }
  expect(scoreLive(samples).issues.requiredLatency.p95).toBe(2500);
  expect(admit(report)).toContain("capacity=5");
});

test("the recipient tail stays visible independently of the issue tail without blocking admission", () => {
  const report = proofWithExtraSamples(6);
  const { samples } = report.languages.en.rooms[0];
  samples[0].renders = samples[0].renders.slice(0, -15);
  simulateArtifacts(report.languages.en.rooms[0]);
  const late = [
    ...samples[1].renders.slice(-15),
    ...samples[2].renders.slice(-12),
  ];
  for (const render of late) {
    render.renderedMs += 600;
  }
  const score = scoreLive(samples);
  expect(score).toMatchObject({
    expected: 828,
    correct: 813,
    p95: 1400,
    requiredLatency: { p95: 2000 },
    issues: {
      expected: 72,
      delivered: 71,
      underTwoSeconds: 69,
      requiredLatency: { p95: 1400 },
    },
    eligible: true,
  });
  expect(score.recall).toBeGreaterThan(0.97);
  expect(admit(report)).toContain("capacity=5");
  for (const render of late) {
    render.renderedMs += 500;
  }
  expect(scoreLive(samples).requiredLatency.p95).toBe(2500);
  expect(admit(report)).toContain("capacity=5");
});

test("a withdrawal needs its own observed session even when all local warning labels match", () => {
  const report = simulatedProofForTests();
  const row = report.languages.en.rooms[0].samples[0];
  row.withdrawals[0].session = undefined;
  expect(() => admit(report)).toThrow("withdrawal session");
  row.withdrawals[0].session = report.languages.en.rooms[1].session;
  expect(() => admit(report)).toThrow("withdrawal session");
});

const candidateEnv = {
  ...env,
  LIVE_ALERT_EVIDENCE: "true",
  LIVE_ALERT_PAIRED: "true",
  LIVE_ALERT_DUAL_URGENT: "true",
  DEEPGRAM_COMMERCIAL_CUES: "true",
};
test("all grouped switches are explicit on every service and bound to release evidence", () => {
  const signed = releaseId(candidateEnv);
  const switches = [
    "LIVE_ALERT_EVIDENCE",
    "LIVE_ALERT_PAIRED",
    "LIVE_ALERT_DUAL_URGENT",
    "DEEPGRAM_COMMERCIAL_CUES",
  ];
  for (const key of switches) {
    expect(() => releaseId({ ...env, [key]: "yes" })).toThrow();
    expect(() => releaseId({ ...fixtureEnv, [key]: "true" })).toThrow();
    if (key !== "LIVE_ALERT_EVIDENCE") {
      expect(releaseId({ ...candidateEnv, [key]: "false" })).not.toBe(signed);
    }
  }
  expect(releaseId({ ...env, LIVE_ALERT_EVIDENCE: "true" })).not.toBe(
    releaseId(env)
  );
  expect(() => releaseId({ ...env, LIVE_ALERT_PAIRED: "true" })).toThrow(
    "word evidence"
  );
  for (const profile of [fixtureEnv, env, candidateEnv]) {
    for (const slot of ["shared", "realtime-a", "realtime-b", "realtime-c"]) {
      for (const item of render(slot, profile).items.filter(
        (i) => i.kind === "Deployment" && i.metadata.name !== "edge"
      )) {
        const settings = Object.fromEntries(
          item.spec.template.spec.containers[0].env.map((e) => [
            e.name,
            e.value,
          ])
        );
        expect(settings.LARITY_RELEASE).toBe(releaseId(profile));
        for (const key of switches) {
          expect(settings[key]).toBe(
            profile === candidateEnv ? "true" : "false"
          );
        }
      }
    }
  }
  const report = simulatedProofForTests();
  report.release = signed;
  const approve = () => admissionSql(JSON.stringify(report), candidateEnv);
  expect(approve).toThrow("alert profile");
  report.languages.en.alertProfile = {
    evidence: true,
    paired: true,
    dualUrgent: true,
    commercialCues: true,
    transitions: false,
  };
  expect(approve()).toContain("capacity=5");
  report.languages.en.alertProfile.dualUrgent = false;
  expect(approve).toThrow("alert profile");
});

test("perfect holdout counts cannot replace measured coverage or an independently recorded control", () => {
  const report = simulatedProofForTests();
  const holdout = report.languages.en.holdout;
  for (const room of holdout.meetings) {
    room.coverage = undefined;
  }
  holdout.labelsSha256 = labelsDigest(holdout.meetings);
  expect(() => admit(report)).toThrow("holdout coverage");
});

test("room evidence must include storage, actual inference and audience canary scans", () => {
  const report = simulatedProofForTests();
  report.languages.en.rooms[0].integrity = undefined;
  expect(() => admit(report)).toThrow("room integrity");
});

test("a clean target hour alone cannot replace the provider ramp and overload recovery", () => {
  const report = simulatedProofForTests();
  report.languages.en.loadStages = undefined;
  expect(() => admit(report)).toThrow("provider load stages");
});

test("load corrections cannot follow a display ID reassigned to a sibling claim", () => {
  const report = simulatedProofForTests();
  const [row] = report.languages.en.rooms[0].samples;
  const first = row.expected.filter((r) => r.claim === "c0");
  const originals = row.renders.filter((r) => r.claim === "c0");
  for (const risk of first) {
    risk.alertId = originals[0].id;
    row.expected.push({ ...risk, claim: "other", alertId: undefined });
  }
  for (const render of originals) {
    row.renders.push({ ...render, claim: "other", id: "second" });
  }
  freezeSyntheticWorkload(report);
  expect(admit(report)).toContain("capacity=5");
  for (const render of row.renders) {
    if (render.claim === "other") {
      render.id = first[0].alertId;
    }
    if (render.claim === "c0") {
      render.id = "second";
    }
  }
  simulateArtifacts(report.languages.en.rooms[0]);
  expect(() => admit(report)).toThrow("withdrawal target");
});

test("load review freezes the original target independently of runtime alert IDs", () => {
  const { rooms } = simulatedProofForTests().languages.en;
  const row = rooms[0].samples[0];
  const hash = workloadDigest(rooms);
  const targets = row.expected.filter((r) => r.alertId);
  row.renders[0].id = "reassigned";
  expect(workloadDigest(rooms)).toBe(hash);
  for (const r of targets) {
    row.expected.push({ ...r, claim: "other" });
  }
  expect(() => workloadDigest(rooms)).toThrow("Ambiguous withdrawal target");
  for (const r of targets) {
    r.alertId = undefined;
  }
  expect(workloadDigest(rooms)).not.toBe(hash);
  const moved = workloadDigest(rooms);
  for (const risk of row.expected) {
    risk.alertId =
      risk.claim === "c0" ? row.expectedWithdrawals[0].id : undefined;
  }
  expect(workloadDigest(rooms)).not.toBe(moved);
});

test("perfect aggregate counts cannot hide a holdout withdrawal from another channel", () => {
  const report = simulatedProofForTests();
  const { meetings } = report.languages.en.holdout;
  const correction = meetings
    .flatMap((m) => m.samples)
    .find((s) => s.withdrawals.length);
  correction.withdrawals[0].channel = 1;
  expect(() => admit(report)).toThrow("challenge");
});
