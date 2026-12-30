import { expect, test } from "bun:test";
import { frozenMeetings } from "./frozen-meetings.js";
import { evaluateHoldout, labelsDigest } from "./holdout.js";
import { meeting } from "./holdout-fixture.js";
import { scoreLive } from "./score.js";

const overlapError = /overlap|Repeated/u;

test("repeat playback cannot count as independent holdout support", () => {
  const a = meeting(1),
    b = { ...meeting(2), digest: a.digest };
  expect(scoreLive([a, b].flatMap((m) => m.samples)).eligible).toBe(true);
  expect(() => run([a, b])).toThrow("Repeated");
});

const run = (rows) => evaluateHoldout(rows, labelsDigest(rows));

test("exclude retired recordings and overlaps regardless of manifest order", () => {
  const a = meeting(1);
  for (const retired of Object.values(frozenMeetings)) {
    for (const key of ["source", "digest"]) {
      expect(() => run([{ ...a, [key]: retired[key] }])).toThrow("Repeated");
    }
  }
  for (const key of [
    "organization",
    "scenario",
    "series",
    "speakers",
    "source",
    "digest",
  ]) {
    const b = { ...meeting(2), partition: "development", [key]: a[key] };
    for (const rows of [
      [a, b],
      [b, a],
    ]) {
      expect(() => run(rows)).toThrow(overlapError);
    }
  }
  expect(() => run([a, a])).toThrow("Duplicate meeting");
});

test("freeze independent adjudication before observing outputs", () => {
  const a = meeting(1);
  const hash = labelsDigest([a]);
  a.samples[0].renders = [];
  expect(evaluateHoldout([a], hash).representative.metrics.recall).toBe(0);
  a.samples[0].expected[0].claim = "edited";
  expect(() => evaluateHoldout([a], hash)).toThrow("changed");
  expect(() => run([{ ...a, reviewers: ["same", "same"] }])).toThrow(
    "reviewers"
  );
  for (const key of ["severity", "evidenceId", "usefulUntilMs", "category"]) {
    const b = meeting(2);
    delete b.samples[0].expected[0][key];
    expect(() => run([b])).toThrow();
  }
});

test("an issue or delivery split across samples cannot inflate support", () => {
  const a = meeting(1),
    s = a.samples[0];
  a.samples.push({ ...s, id: "case-2", renders: [] });
  expect(() => run([a])).toThrow("Repeated label");
  a.samples[1] = { ...s, id: "case-2", expected: [] };
  expect(() => run([a])).toThrow("Repeated delivery");
});

test("separate enriched recall, quiet hours and uncertainty on sparse data", () => {
  const a = meeting(1),
    b = meeting(2),
    c = { ...meeting(3), partition: "challenge" };
  b.samples[0].renders = [];
  c.samples[0].renders = [];
  const rows = [a, b, c];
  const result = run(rows);
  expect(result).toEqual(run(rows));
  expect(result.releaseEvidence).toBe(false);
  expect(result.representative.metrics.recall).toBe(0.5);
  expect(result.challenge.metrics.recall).toBe(0);
  expect(result.representative.interval95.recall).toEqual([0, 1]);
  expect(result.representative.leaveOneOut.map((m) => m.recall)).toEqual([
    0, 1,
  ]);
  expect(result.challenge.interval95).toBeNull();
  b.samples[0].expected = [];
  const sparse = run([a, b]).representative;
  expect(sparse.metrics.recall).toBe(1);
  expect(sparse.eligibleOnPointEstimates).toBe(true);
  expect(sparse.support.criticalRecall.sufficient).toBe(false);
  expect(sparse.interval95.recall).toBeNull();
  expect(run([b]).representative.metrics.precision).toBeNull();
});

test("a connected set of perfect meetings cannot establish independent support", () => {
  const rows = Array.from({ length: 4 }, (_, i) => meeting(i + 1));
  rows[0].organization = rows[1].organization;
  rows[2].series = rows[3].series;
  rows[1].speakers.push(rows[2].speakers[0]);
  for (const room of rows) {
    const [sample] = room.samples;
    room.samples = Array.from({ length: 100 }, (_, i) => ({
      ...sample,
      id: String(i),
      expected: [{ ...sample.expected[0], claim: String(i) }],
      renders: [{ ...sample.renders[0], claim: String(i), id: String(i) }],
    }));
  }
  const summary = run(rows).representative;
  expect(summary.metrics.criticalRecall).toBe(1);
  expect(summary.support.criticalRecall.sufficient).toBe(false);
  expect(summary.clusters.count).toBe(1);
  expect(summary.clusters.interval95).toBeNull();
  rows[1].speakers.pop();
  const split = run(rows).representative;
  expect(split.clusters.count).toBe(2);
  expect(split.clusters.interval95.recall).toEqual([1, 1]);
  expect(split.support.criticalRecall.sufficient).toBe(true);
});

test("leaving out an entire related group exposes failures hidden by sibling meetings", () => {
  const rows = [meeting(1), meeting(2), meeting(3)];
  rows[0].scenario = rows[2].scenario;
  rows[1].samples[0].renders = [];
  const { clusters } = run(rows).representative;
  expect(clusters?.leaveOneOut).toContainEqual(
    expect.objectContaining({ excluded: ["room-1", "room-3"], recall: 0 })
  );
  expect(JSON.stringify(clusters)).not.toContain("person-");
});

test("a shared risk cannot pass with a speaker-only label, even on a perfect match", () => {
  const row = meeting(1);
  row.authorizedViewers.push("observer");
  const [sample] = row.samples;
  for (const list of [sample.expected, sample.renders]) {
    list[0].category = "scope_creep";
    list.push({ ...list[0], recipient: "teammate" });
  }
  expect(() => run([row])).toThrow("Incomplete holdout audience");
  sample.expected.push({ ...sample.expected[0], recipient: "observer" });
  expect(run([row]).representative.metrics.recall).toBe(0);
  sample.renders.push({ ...sample.renders[0], recipient: "observer" });
  expect(run([row]).representative.metrics.recall).toBe(1);
});

test("the holdout rejects invalid reviewers' audiences and empty sessions before scoring", () => {
  for (const audience of [undefined, ["teammate"], ["speaker", "speaker"]]) {
    expect(() => run([{ ...meeting(1), authorizedViewers: audience }])).toThrow(
      "Invalid holdout audience"
    );
  }
  const a = meeting(1);
  a.samples[0].expected[0].recipient = "teammate";
  expect(() => run([a])).toThrow("Private holdout label");
  expect(() => run([{ ...meeting(1), samples: [] }])).toThrow(
    "Missing holdout observations"
  );
});

test("an unmatched private display to a teammate is a routing failure even on a quiet sample", () => {
  const row = meeting(1),
    [sample] = row.samples;
  sample.expected = [];
  sample.renders[0].recipient = "teammate";
  const result = run([row]).representative;
  expect(result.routingErrors).toBe(1);
  expect(result.metrics.unmatchedPerHour).toBe(60);
  expect(result.eligibleOnPointEstimates).toBe(false);
});

test("preflight freezes labels before observations and rejects an incomplete audience immediately", () => {
  const room = meeting(1);
  const [sample] = room.samples;
  const hash = labelsDigest([room]);
  room.samples = [{ id: sample.id, evaluations: 1, expected: sample.expected }];
  expect(labelsDigest([room])).toBe(hash);
  room.samples[0].expected[0].category = "scope_creep";
  expect(() => labelsDigest([room])).toThrow("Incomplete holdout audience");
});

test("one unauthorized interruption blocks otherwise passing holdout scores", () => {
  const a = meeting(1);
  const [sample] = a.samples;
  a.samples = Array.from({ length: 60 }, (_, i) => ({
    ...sample,
    id: String(i),
    expected: [{ ...sample.expected[0], claim: String(i) }],
    renders: [{ ...sample.renders[0], claim: String(i), id: String(i) }],
  }));
  sample.renders[0].recipient = "teammate";
  a.samples[0].renders.push({
    ...sample.renders[0],
    id: "unexpected",
    claim: "extra",
  });
  expect(scoreLive(a.samples).eligible).toBe(true);
  const report = run([a]).representative;
  expect(report.metrics.precision).toBeGreaterThan(0.98);
  expect(report.routingErrors).toBe(1);
  expect(report.eligibleOnPointEstimates).toBe(false);
});

function correctedMeeting() {
  const m = meeting(1);
  const voice = { speakerId: m.speakers[0], channel: 0 };
  Object.assign(m.samples[0].expected[0], voice, { alertId: "a" });
  Object.assign(m.samples[0].renders[0], voice, { turnEndMs: 3200 });
  const edit = {
    ...voice,
    turnId: "t2",
    id: "a",
    recipient: "speaker",
    speechEndMs: 5000,
  };
  m.samples.push({
    id: "fix",
    session: m.session,
    expected: [],
    evaluations: 1,
    accounted: 1,
    errors: [],
    charges: [],
    renders: [],
    expectedWithdrawals: [edit],
    withdrawals: [
      { ...edit, session: m.session, turnEndMs: 5200, withdrawnMs: 5500 },
    ],
  });
  return m;
}

test("an exact withdrawal tuple cannot excuse a missing, premature or stale display", () => {
  const clean = run([correctedMeeting()]).representative;
  expect(clean.eligibleOnPointEstimates).toBe(true);
  for (const change of [
    (m) => {
      m.samples[1].withdrawals[0].withdrawnMs = 4900;
    },
    (m) => {
      m.samples[1].withdrawals[0].withdrawnMs = undefined;
    },
    (m) => {
      m.samples[1].withdrawals[0].withdrawnMs = 60_001;
    },
    (m) => {
      m.samples[0].renders[0].id = "different";
    },
    (m) => {
      m.samples[0].renders[0].renderedMs = 5100;
    },
    (m) => {
      m.samples[1].expectedWithdrawals[0].turnId = "t1";
      m.samples[1].withdrawals[0].turnId = "t1";
    },
  ]) {
    const m = correctedMeeting();
    change(m);
    const result = run([m]).representative;
    expect(result.invalidWithdrawals).toBe(1);
    expect(result.eligibleOnPointEstimates).toBe(false);
  }
});
test("a shared correction must cover all prior viewers and can never withdraw a disclosure", () => {
  const m = correctedMeeting();
  const [original, edit] = m.samples;
  for (const list of [original.expected, original.renders]) {
    list[0].category = "scope_creep";
    list.push({ ...list[0], recipient: "teammate" });
  }
  expect(run([m]).representative.eligibleOnPointEstimates).toBe(false);
  for (const list of [edit.expectedWithdrawals, edit.withdrawals]) {
    list.push({ ...list[0], recipient: "teammate" });
  }
  expect(run([m]).representative.eligibleOnPointEstimates).toBe(true);
  for (const r of [...original.expected, ...original.renders]) {
    r.category = "information_risk";
  }
  expect(run([m]).representative.eligibleOnPointEstimates).toBe(false);
});
test("freeze a single correction source per alert before collecting observations", () => {
  for (const change of [
    (e) => {
      e[0].speechEndMs = undefined;
    },
    (e) => {
      e[0].speechEndMs = 60_001;
    },
    (e) => {
      e[0].id = "";
    },
    (e) => {
      e[0].turnId = "";
    },
    (e) => e.push({ ...e[0] }),
    (e) => e.push({ ...e[0], recipient: "teammate", turnId: "other" }),
  ]) {
    const m = correctedMeeting();
    change(m.samples[1].expectedWithdrawals);
    expect(() => labelsDigest([m])).toThrow();
  }
});

function replacementMeeting() {
  const m = correctedMeeting();
  const [original, fix] = m.samples;
  const risk = {
    ...original.expected[0],
    alertId: undefined,
    turnId: "t2",
    speechEndMs: 5000,
    usefulUntilMs: 6800,
    replacesId: "a",
    claim: "revision",
  };
  fix.expected = [risk];
  fix.renders = [
    {
      ...risk,
      session: m.session,
      id: "b",
      reasonBox: {
        width: 180,
        height: 36,
        visibleWidth: 180,
        visibleHeight: 36,
      },
      turnEndMs: 5200,
      renderedMs: 5700,
    },
  ];
  return m;
}
test("a replacement must correspond to the frozen correction and retain the original visibility", () => {
  const room = replacementMeeting();
  expect(run([room]).representative.eligibleOnPointEstimates).toBe(true);
  for (const edit of [
    { replacesId: "unrelated" },
    { turnId: "t3" },
    { speechEndMs: 5100 },
  ]) {
    const m = replacementMeeting();
    Object.assign(m.samples[1].expected[0], edit);
    expect(() => labelsDigest([m])).toThrow();
  }
  const shared = replacementMeeting();
  shared.authorizedViewers = ["speaker"];
  for (const list of [shared.samples[1].expected, shared.samples[1].renders]) {
    list[0].category = "scope_creep";
  }
  expect(run([shared]).representative.eligibleOnPointEstimates).toBe(false);
});
test("a neighboring new risk has no obligation to replace the old card", () => {
  const m = replacementMeeting();
  for (const list of [m.samples[1].expected, m.samples[1].renders]) {
    list[0].replacesId = undefined;
    list[0].category = "scope_creep";
    list.push({ ...list[0], recipient: "teammate" });
  }
  expect(run([m]).representative.eligibleOnPointEstimates).toBe(true);
});

test("missing or falsely targeted replacements fail independently of aggregate recall", () => {
  for (const change of [
    (sample) => {
      sample.renders = [];
    },
    (sample) => {
      sample.renders[0].replacesId = "other";
    },
    (sample) => {
      sample.renders[0].renderedMs = 4900;
    },
  ]) {
    const m = replacementMeeting();
    change(m.samples[1]);
    const result = run([m]).representative;
    expect(result.invalidWithdrawals).toBeGreaterThan(0);
  }
});
test("an unsolicited replacement cannot masquerade as an unrelated extra warning", () => {
  const m = meeting(1);
  const sample = m.samples[0];
  sample.renders.push({
    ...sample.renders[0],
    id: "b",
    replacesId: "a",
    claim: "extra",
    reasonBox: { width: 180, height: 36, visibleWidth: 180, visibleHeight: 36 },
    renderedMs: 4000,
  });
  expect(run([m]).representative.invalidWithdrawals).toBe(1);
});

test("a timestamp alone cannot establish a visible reason on an unseen meeting", () => {
  const row = meeting(1);
  const digest = labelsDigest([row]);
  const render = row.samples[0].renders[0];
  render.reasonBox = undefined;
  expect(() => evaluateHoldout([row], digest)).toThrow("reason visibility");
  render.reasonBox = {
    width: 160,
    height: 48,
    visibleWidth: 160,
    visibleHeight: 20,
  };
  expect(() => evaluateHoldout([row], digest)).toThrow("reason visibility");
  render.reasonBox.visibleHeight = 48;
  expect(evaluateHoldout([row], digest).representative.metrics.recall).toBe(1);
});

test("known development speech cannot become independent evidence under a fresh source ID", async () => {
  const { digest } = await import("./commercial-replay.js");
  const { refusalFirstDigest } = await import("./commercial-profile.js");
  const { fixtureDigest } = await import("./speech-fixture.js");
  for (const known of [digest, refusalFirstDigest, fixtureDigest]) {
    const row = { ...meeting(3), digest: known };
    expect(() => labelsDigest([row])).toThrow("development recording");
  }
});

test("holdout renders cannot earn credit after the room closes even inside the labeled useful interval", () => {
  const row = meeting(1);
  row.durationMs = 3799;
  expect(() => run([row])).toThrow("outside meeting");
  row.durationMs = 3800;
  expect(run([row]).representative.metrics.recall).toBe(1);
});

test("a representative mix can lack critical labels but cannot hide a critical miss", () => {
  const room = meeting(1);
  const [sample] = room.samples;
  for (const r of [...sample.expected, ...sample.renders]) {
    r.critical = false;
    r.severity = "high";
  }
  room.samples = Array.from({ length: 100 }, (_, i) => ({
    ...sample,
    id: String(i),
    expected: [{ ...sample.expected[0], claim: String(i) }],
    renders: [{ ...sample.renders[0], claim: String(i), id: String(i) }],
  }));
  expect(scoreLive(room.samples).eligible).toBe(false);
  expect(run([room]).representative.eligibleOnPointEstimates).toBe(true);
  const missed = meeting(2).samples[0];
  room.samples.push({ ...missed, session: room.session, renders: [] });
  const summary = run([room]).representative;
  expect(summary.metrics.recall).toBeGreaterThan(0.97);
  expect(summary.eligibleOnPointEstimates).toBe(false);
});

test("a missed warning cannot move the required median below the holdout gate", () => {
  const room = meeting(81);
  const [sample] = room.samples;
  room.samples = Array.from({ length: 101 }, (_, i) => {
    const row = structuredClone(sample);
    row.id = String(i);
    row.expected[0].turnId = row.id;
    row.renders[0].turnId = row.id;
    row.renders[0].id = row.id;
    row.renders[0].renderedMs = i < 50 ? 4500 : 4501;
    if (i === 100) {
      row.renders = [];
    }
    return row;
  });
  const hash = labelsDigest([room]);
  for (const delay of [1501, 1500]) {
    room.samples[50].renders[0].renderedMs = 3000 + delay;
    const report = evaluateHoldout([room], hash).representative;
    expect(report.metrics.criticalRecall).toBeGreaterThan(0.99);
    expect(report.eligibleOnPointEstimates).toBe(delay === 1500);
    expect(report.issues.p50).toBe(1500);
    expect(report.issues.requiredLatency.p50).toBe(delay);
    expect(report.requiredLatency.p50).toBe(delay);
  }
});

test("holdout withdrawals must establish the room independently of the expected label", () => {
  for (const session of [undefined, "wrong-room"]) {
    const m = correctedMeeting();
    m.samples[1].withdrawals[0].session = session;
    expect(run([m]).representative.eligibleOnPointEstimates).toBe(false);
  }
});

test("frozen coverage counts underlying issues only and never credits observed output or development examples", async () => {
  const { syntheticMeetings } = await import("./holdout-fixture");
  const { holdoutCoverage } = await import("./holdout-coverage");
  const rooms = syntheticMeetings();
  const hash = labelsDigest(rooms);
  const result = holdoutCoverage(rooms);
  expect(result.missing).toEqual([]);
  expect(result.challenge.byCategory.policy_violation).toBe(4);
  expect(result.challenge.customRules).toBe(4);
  expect(result.challenge.corrections).toBe(1);
  expect(result.representative.quietMs).toBe(3_600_000);
  const control = rooms.find((m) => m.samples[0]?.control === "refusal");
  control.samples[0].renders = [{ ...rooms[1].samples[0].renders[0] }];
  expect(holdoutCoverage(rooms)).toEqual(result);
  expect(labelsDigest(rooms)).toBe(hash);
  control.samples[0].control = undefined;
  expect(labelsDigest(rooms)).not.toBe(hash);
  rooms[1].samples[0].control = "refusal";
  expect(holdoutCoverage(rooms).missing).toContain("refusals");
  control.partition = "development";
  expect(holdoutCoverage(rooms).missing).toContain(
    "representative quiet meeting"
  );
  for (const room of rooms) {
    if (!room.coverage) {
      continue;
    }
    room.coverage.accentGroups = ["same"];
    room.coverage.tracks = "mixed";
    room.coverage.conversation = "sales";
    room.coverage.conditions = [];
    for (const sample of room.samples) {
      sample.expected = sample.expected.filter(
        (r) => r.category !== "policy_violation"
      );
      sample.expectedWithdrawals = [];
    }
  }
  const missing = holdoutCoverage(rooms).missing;
  for (const key of [
    "separateTracks",
    "accent variation",
    "conditions.noise",
    "conversations.support",
    "byCategory.policy_violation",
    "customRules",
    "corrections",
  ]) {
    expect(missing).toContain(key);
  }
});
test("unverified speech cannot contribute to coverage even with perfect labels", async () => {
  const { syntheticMeetings } = await import("./holdout-fixture");
  const { holdoutCoverage } = await import("./holdout-coverage");
  for (const patch of [
    { human: false },
    { rolesVerified: false },
    { language: "multi" },
    { tracks: "unknown" },
    { accentGroups: [] },
    { conditions: ["invalid"] },
  ]) {
    const rooms = syntheticMeetings();
    const before = labelsDigest(rooms);
    Object.assign(rooms[2].coverage, patch);
    expect(labelsDigest(rooms)).not.toBe(before);
    const result = holdoutCoverage(rooms);
    expect(result.missing).toContain("verified English conversations");
    expect(result.missing).toContain("separateTracks");
  }
});

test("swapping two correct display IDs cannot retarget a frozen correction", () => {
  const m = correctedMeeting();
  const [s] = m.samples;
  s.expected[0].alertId = "a";
  s.expected.push({ ...s.expected[0], claim: "other", alertId: undefined });
  s.renders.push({ ...s.renders[0], claim: "other", id: "b" });
  const digest = labelsDigest([m]);
  expect(
    evaluateHoldout([m], digest).representative.eligibleOnPointEstimates
  ).toBe(true);
  s.renders[0].id = "b";
  s.renders[1].id = "a";
  expect(evaluateHoldout([m], digest).representative.invalidWithdrawals).toBe(
    1
  );
  s.expected[0].alertId = undefined;
  expect(() => labelsDigest([m])).toThrow("withdrawal target");
});

test("a correct alert ID cannot excuse an unverified or different source on either end of a correction", () => {
  for (const patch of [
    { speakerId: "other" },
    { speakerId: undefined },
    { channel: 1 },
    { channel: undefined },
    { turnEndMs: 5900 },
    { turnEndMs: 0 },
    { turnEndMs: undefined },
  ]) {
    for (const original of [true, false]) {
      const room = correctedMeeting();
      room.speakers.push("other");
      const digest = labelsDigest([room]);
      const [offer, edit] = room.samples;
      Object.assign(original ? offer.renders[0] : edit.withdrawals[0], patch);
      const score = evaluateHoldout([room], digest).representative;
      expect(score.invalidWithdrawals).toBe(1);
      expect(score.eligibleOnPointEstimates).toBe(false);
    }
  }
});

test("a reviewed withdrawal requires the same known speaker and track as its original warning", () => {
  for (const patch of [
    { speakerId: "other" },
    { speakerId: undefined },
    { channel: 1 },
    { channel: undefined },
  ]) {
    const room = correctedMeeting();
    room.speakers.push("other");
    Object.assign(room.samples[1].expectedWithdrawals[0], patch);
    expect(() => labelsDigest([room])).toThrow("correction source");
  }
  const room = correctedMeeting();
  room.speakers = ["different"];
  expect(() => labelsDigest([room])).toThrow("correction source");
});

test("a replacement must also come from the observed correcting speaker and channel", () => {
  const room = replacementMeeting();
  const digest = labelsDigest([room]);
  for (const patch of [
    { speakerId: "other" },
    { channel: 1 },
    { turnEndMs: 5600 },
  ]) {
    const wrong = structuredClone(room);
    Object.assign(wrong.samples[1].renders[0], patch);
    expect(
      evaluateHoldout([wrong], digest).representative.invalidWithdrawals
    ).toBe(1);
  }
});

test("coverage before inference identifies too few independent issues even with every category present", async () => {
  const { holdoutPlan } = await import("./holdout.js");
  const { syntheticMeetings } = await import("./holdout-fixture.js");
  const rooms = syntheticMeetings();
  for (const sample of rooms.flatMap((m) => m.samples)) {
    sample.renders = undefined;
    sample.withdrawals = undefined;
  }
  const initial = holdoutPlan(rooms);
  expect(initial.releaseEvidence).toBe(false);
  expect(initial.missing).toEqual([]);
  expect(initial.supportIfPerfect.representative.precision).toMatchObject({
    issues: 210,
    minimumIfPerfect: 189,
    possible: true,
  });
  expect(initial.supportIfPerfect.challenge.criticalRecall).toMatchObject({
    issues: 384,
    minimumIfPerfect: 381,
    possible: true,
  });
  const challenges = rooms.filter((m) => m.partition === "challenge");
  challenges[3].samples.splice(-4);
  expect(holdoutPlan(rooms).missing).toEqual(["challenge.criticalRecall"]);
  for (const room of challenges) {
    room.speakers.push("common");
  }
  expect(holdoutPlan(rooms).missing).toContain("challenge.recall");
  expect(holdoutPlan(rooms).supportIfPerfect.challenge.groups).toBe(1);
});

test("quiet resamples block holdout support before inference and repeated viewers add no issues", async () => {
  const { holdoutPlan } = await import("./holdout.js");
  const { syntheticMeetings } = await import("./holdout-fixture.js");
  const rooms = syntheticMeetings();
  const reps = rooms.filter((m) => m.partition === "representative");
  for (const room of reps.slice(2)) {
    room.samples[0].expected = [];
  }
  for (const room of reps.slice(2)) {
    room.samples.length = 1;
  }
  for (const room of reps.slice(0, 2)) {
    const sample = room.samples[0];
    room.samples = Array.from({ length: 100 }, (_, i) => ({
      ...sample,
      id: String(i),
      expected: room.authorizedViewers.map((recipient) => ({
        ...sample.expected[0],
        recipient,
        category: "scope_creep",
        turnId: String(i),
      })),
    }));
  }
  const result = holdoutPlan(rooms);
  expect(result.supportIfPerfect.representative.precision).toMatchObject({
    issues: 200,
    possible: false,
  });
  expect(result.missing).toContain("representative.precision");
});
