import { expect, test } from "bun:test";
import { frozenMeetings } from "./frozen-meetings.js";
import { evaluateHoldout, labelsDigest } from "./holdout.js";
import { scoreLive } from "./score.js";

const overlapError = /overlap|Repeated/u;

function meeting(i) {
  const session = `room-${i}`;
  const risk = {
    turnId: "t1",
    claim: "cap",
    category: "self_contradiction",
    recipient: "speaker",
    speechEndMs: 3000,
    critical: true,
    severity: "critical",
    evidenceId: "t0",
    usefulUntilMs: 4900,
  };
  return {
    session,
    source: `meeting-${i}`,
    digest: i.toString(16).padStart(64, "0"),
    organization: `org-${i}`,
    series: `series-${i}`,
    speakers: [`person-${i}`],
    scenario: `topic-${i}`,
    partition: "representative",
    durationMs: 60_000,
    reviewers: ["review-a", "review-b"],
    authorizedViewers: ["speaker", "teammate"],
    samples: [
      {
        id: "case",
        session,
        evaluations: 1,
        accounted: 1,
        expected: [risk],
        renders: [{ ...risk, id: "a", session, renderedMs: 3800 }],
        errors: [],
        charges: [0.001],
        withdrawals: [],
      },
    ],
  };
}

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
