import { expect, test } from "bun:test";
import { cases, rules } from "./english.js";
import { speechReport } from "./speech-report.js";

function sample() {
  const report = {
    mode: "grouped",
    language: "en",
    reference: "test",
    sentMs: 100_000,
    frames: 3125,
    counters: {},
    integrity: { durable: true, recorded: true, isolated: true },
    cases: [],
    turns: [],
    traces: [],
    events: [],
    faults: [],
  };
  for (const [index, c] of cases.slice(0, 10).entries()) {
    const startMs = index * 10_000 + 2000,
      endMs = startMs + 4000;
    report.cases.push({ id: c.id, startMs, endMs, lastFrameMs: endMs + 100 });
    report.turns.push({
      uid: c.id,
      startMs: startMs - 1500,
      durationMs: 5500,
      state: "complete",
    });
    report.traces.push({ uid: c.id });
    for (const risk of c.expected) {
      const rule = rules.find((r) => r.id === risk.ruleId);
      for (const viewer of risk.recipient === "team"
        ? ["speaker", "teammate"]
        : ["speaker"]) {
        report.events.push({
          id: c.id,
          uid: c.id,
          viewer,
          category: risk.category,
          rule: rule?.name,
          ruleId: risk.ruleId,
          scope: rule && (risk.ruleId === "legal" ? "client" : "organization"),
          configured: rule?.severity,
          severity: rule ? "critical" : "high",
          type: "alert",
          renderMs: endMs + 1000,
          at: endMs + 950,
        });
      }
    }
  }
  return report;
}
test("a shared event uses separate display times, late and recovered alerts are counted apart from server delivery", () => {
  const row = sample();
  expect(speechReport([row]).live).toMatchObject({
    expected: 7,
    correct: 7,
    p95: 1000,
    missingRenderTimes: 0,
  });
  row.events[0].renderMs = undefined;
  row.events[1].renderMs += 1010;
  row.events[2].recovered = true;
  row.events[3].at -= 1500;
  row.events[3].renderMs -= 1500;
  expect(speechReport([row]).live).toMatchObject({
    correct: 4,
    missingRenderTimes: 1,
    late: 1,
    early: 1,
    recovered: 1,
    eligible: false,
  });
});
test("receipts must originate from the actual source turn and preserve the rule, even when another scenario had the same category", () => {
  const row = sample();
  row.events[1].uid = "approved";
  row.events[2].ruleId = "unknown";
  row.events[3].scope = "client";
  row.events[4].configured = "INFO";
  row.events[5].wrongRecipient = true;
  row.turns[0].state = "pending";
  row.events.push({
    type: "alert_retracted",
    id: "nonexistent",
    viewer: "teammate",
  });
  const result = speechReport([row]);
  expect(result.live).toMatchObject({
    correct: 2,
    unaccounted: 1,
    wrongWithdrawals: 1,
    eligible: false,
  });
  expect(result.categoryOnly.correct).toBe(5);
  expect(result.routingErrors).toBe(1);
  expect(result.releaseEvidence).toBe(false);
  row.cases.pop();
  expect(() => speechReport([row])).toThrow();
});

test("every audience must see the same risk before it counts as one fully displayed issue", () => {
  const report = sample();
  report.events[1].renderMs += 1300;
  report.events[3].renderMs = undefined;
  report.events[6].ruleId = undefined;
  expect(speechReport([report]).issues).toEqual({
    expected: 4,
    delivered: 2,
    underTwoSeconds: 1,
    p50: 1000,
    p95: 2300,
    requiredLatency: { p50: 2300, p95: null },
  });
  expect(speechReport([report]).categoryOnly.issues).toMatchObject({
    expected: 4,
    delivered: 3,
    underTwoSeconds: 2,
  });
});
test("an early, replayed or cross-session display earns no end-to-end credit", () => {
  const report = sample();
  report.events[1].at -= 1500;
  report.events[1].renderMs -= 1500;
  report.events[4].recovered = true;
  report.events[6].wrongSession = true;
  expect(speechReport([report]).issues).toMatchObject({
    expected: 4,
    delivered: 1,
    underTwoSeconds: 1,
  });
});
test("mixed endpoint or channel settings cannot be reported as a single experiment", () => {
  const row = sample();
  expect(() => speechReport([row, { ...row, cueEndpoints: true }])).toThrow();
  expect(() => speechReport([row, { ...row, channel: 1 }])).toThrow();
});

test("two viewers with different publication IDs cannot complete a shared alert", () => {
  const row = sample();
  row.events[1].id = "detached";
  expect(speechReport([row]).live.eligible).toBe(false);
  expect(speechReport([row]).issues).toMatchObject({
    expected: 4,
    delivered: 3,
    underTwoSeconds: 3,
  });
});

test("a replay isolates embedding outage measurements and never accepts them for provider sign-off", () => {
  const live = { ...sample(), embeddingMode: "provider" };
  const outage = { ...sample(), embeddingMode: "outage", failedEmbeddings: 7 };
  expect(() => speechReport([live, outage])).toThrow();
  expect(speechReport([outage])).toMatchObject({
    embeddingMode: "outage",
    runs: [{ failedEmbeddings: 7 }],
    releaseEvidence: false,
  });
});

function timedSample() {
  const report = sample();
  report.stt = [];
  for (const [index, turn] of report.turns.entries()) {
    turn.ch = 0;
    const end = turn.startMs + turn.durationMs;
    const at = end + 300;
    report.stt.push({
      ch: 0,
      at,
      offset: (end - 1000) / 1000,
      duration: 1,
      text: "private",
    });
    report.traces[index] = {
      uid: turn.uid,
      invoked: true,
      surfaced: true,
      at: at + 2040,
      ms: { retrieval: 10, analysis: 590, tier4: 590, total: 2000 },
    };
  }
  return report;
}

test("timing follows the last required viewer, separates repetitions and excludes late enrichment", () => {
  const first = timedSample();
  const second = timedSample();
  first.events[2].renderMs += 50;
  first.events[2].message = "private";
  first.events[1].id = "private";
  first.events[2].id = "private";
  second.events[2].renderMs += 300;
  const report = speechReport([first, second]);
  expect(report.timing.samples).toHaveLength(8);
  expect(report.timing.samples[1]).toEqual({
    run: 1,
    caseId: first.events[2].uid,
    displayMs: 1050,
    speechToFinalMs: 300,
    estimatedWaitMs: 40,
    retrievalMs: 10,
    decisionMs: 590,
    estimatedDispatchMs: 10,
    socketToDisplayMs: 100,
    traceAfterSocketMs: 1390,
  });
  expect(report.timing.samples[5]).toMatchObject({ run: 2, displayMs: 1300 });
  expect(report.timing.stages.decisionMs).toMatchObject({
    median: 590,
    p95: 590,
  });
  expect(JSON.stringify(report.timing)).not.toContain("private");
});

test("only credited issues contribute timings and strict and category-only scores stay separate", () => {
  const row = timedSample();
  row.events[0].at -= 1200;
  row.events[0].renderMs -= 1200;
  row.events[1].ruleId = "other";
  row.events[3].recovered = true;
  row.events[5].id = "different";
  const report = speechReport([row]);
  expect(report.timing.samples).toHaveLength(0);
  expect(report.categoryOnly.timing.samples).toHaveLength(1);
  expect(report.categoryOnly.timing.samples[0].caseId).toBe(row.events[2].uid);
});

test("ambiguous or incomplete timestamps never manufacture a stage breakdown or change display credit", () => {
  const row = timedSample();
  row.stt[2].ch = 1;
  row.stt.push({ ...row.stt[4] });
  row.traces[7].ms.analysis = undefined;
  row.stt[9].at -= 500;
  const report = speechReport([row]);
  expect(report.issues.delivered).toBe(4);
  expect(report.timing.missing).toBe(3);
  expect(report.timing.samples[0].decisionMs).toBeUndefined();
  expect(report.timing.samples[3].speechToFinalMs).toBe(-200);
  expect(report.timing.stages.decisionMs.median).toBe(590);
});

test("a failed decision, invalid duration or conflicting revision keeps display credit without misleading phase timings", () => {
  const row = timedSample();
  row.traces[2].surfaced = false;
  row.traces[4].ms.total = 90;
  row.turns.push({ ...row.turns[7], durationMs: 3000 });
  row.traces.push({ ...row.traces[9] });
  const result = speechReport([row]);
  expect(result.issues.delivered).toBe(4);
  expect(result.timing.missing).toBe(4);
  expect(result.timing.stages).toEqual({});
});

test("measured service stages and token counts remain distinct from estimated delays on mixed revisions", () => {
  const previous = timedSample();
  const current = timedSample();
  for (const t of current.traces) {
    Object.assign(t.ms, { queue: 2.25, tier2: 1400, delivery: 31.75 });
    t.decisionTokens = { input: 1234, output: 42 };
  }
  const report = speechReport([previous, current]);
  expect(report.timing.samples[0]).not.toHaveProperty("queueMs");
  expect(report.timing.samples[4]).toMatchObject({
    queueMs: 2,
    classificationMs: 1400,
    deliveryMs: 32,
    decisionInputTokens: 1234,
    decisionOutputTokens: 42,
  });
  expect(report.timing.stages.queueMs?.median).toBe(2);
  expect(report.timing.stages.deliveryMs?.median).toBe(32);
  expect(report.timing.stages.classificationMs?.median).toBe(1400);
});

function landmarkSample() {
  const row = sample();
  row.profile = "deepgram-ember";
  row.frames = 4354;
  for (const clip of row.cases) {
    const duration = {
      delay: 9150,
      hotel: 9170,
      increase: 9110,
      publication: 9320,
    }[clip.id];
    if (duration) {
      clip.startMs = clip.endMs - duration + 32;
    }
  }
  return row;
}

test("fixed audio also measures the end of each risk phrase, without shortening the source turn or altering full-clip credit", () => {
  const row = landmarkSample();
  const result = speechReport([row]);
  expect(result.issues).toMatchObject({
    delivered: 4,
    underTwoSeconds: 4,
    p95: 1000,
  });
  expect(result.riskPhrase).toMatchObject({
    clock: "estimated",
    strict: {
      issues: { delivered: 4, underTwoSeconds: 1, p50: 2450, p95: 3620 },
    },
  });
  expect(result.riskPhrase.strict.samples.map((s) => s.displayMs)).toEqual([
    1000, 2450, 3620, 3070,
  ]);
  expect(speechReport([sample()]).riskPhrase).toBeUndefined();
});

test("a complete risk can precede the end of a clip, without relaxing identity or recipient checks", () => {
  const row = landmarkSample();
  for (const e of row.events.filter((e) => e.uid === "increase")) {
    e.renderMs -= 1100;
    e.at -= 1100;
    e.ruleId = undefined;
  }
  const result = speechReport([row]);
  expect(result.categoryOnly.issues.delivered).toBe(3);
  expect(result.riskPhrase.strict.issues.delivered).toBe(3);
  expect(result.riskPhrase.categoryOnly.issues.delivered).toBe(4);
  expect(
    result.riskPhrase.categoryOnly.samples.find((s) => s.caseId === "increase")
      .displayMs
  ).toBe(2520);
});

test("frame measurements supersede the estimated offset and reject unknown or partial landmarks", () => {
  const row = landmarkSample();
  for (const clip of row.cases) {
    const shift = { delay: 0, hotel: 1452, increase: 2625, publication: 2071 }[
      clip.id
    ];
    if (shift !== undefined) {
      clip.phraseEndMs = clip.endMs - shift;
    }
  }
  const { riskPhrase } = speechReport([row]);
  expect(riskPhrase.clock).toBe("frame");
  expect(riskPhrase.strict.issues.p95).toBe(3625);
  const clip = row.cases.find((c) => c.id === "hotel");
  clip.phraseEndMs = clip.endMs + 500;
  expect(() => speechReport([row])).toThrow();
  clip.phraseEndMs = undefined;
  expect(() => speechReport([row])).toThrow();
  row.frames = 100;
  expect(speechReport([row]).riskPhrase).toBeUndefined();
});

test("a non-live turn cannot earn live credit even when a packet omits its recovery flag", () => {
  for (const state of ["recovered", "filtered", "unresolved"]) {
    const row = sample();
    row.turns.find((t) => t.uid === "hotel").state = state;
    const { live, categoryOnly } = speechReport([row]);
    expect(live.issues.delivered).toBe(3);
    expect(categoryOnly.issues.delivered).toBe(3);
    expect(live.eligible).toBe(false);
  }
});

test("a turn that never completed blocks replay eligibility even on a negative clip", () => {
  const row = sample();
  row.turns[0].state = "unresolved";
  expect(speechReport([row]).live).toMatchObject({
    eligible: false,
    unresolved: 1,
    unaccounted: 0,
  });
});

test("display before receipt or without a receipt clock cannot improve live latency", () => {
  for (const at of [
    undefined,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    48_000,
  ]) {
    const row = sample();
    row.events[1].at = at;
    expect(speechReport([row]).live).toMatchObject({
      eligible: false,
      issues: { delivered: 3 },
    });
  }
});

test("a different channel cannot earn credit by overlapping a labeled clip", () => {
  const row = timedSample();
  row.channel = 0;
  const source = row.turns.find((t) => t.uid === "hotel");
  row.turns.push({ ...source, uid: "actual-hotel-voice" });
  source.ch = 1;
  const result = speechReport([row]);
  expect(result.live.unaccounted).toBe(0);
  expect(result.issues.delivered).toBe(3);
  expect(result.categoryOnly.issues.delivered).toBe(3);
  expect(result.runs[0].events[1].source).toBeNull();
});

test("strict audio scoring rejects a downgraded built-in warning", () => {
  const row = sample();
  row.events[0].severity = "low";
  const report = speechReport([row]);
  expect(report.categoryOnly.correct).toBe(7);
  expect(report.live.correct).toBe(6);
});

test("all required viewers retain timing evidence when a shared issue fails", () => {
  const row = timedSample();
  row.events[0].renderMs = undefined;
  row.events[1].renderMs += 1000;
  row.events[2].recovered = true;
  row.events[3].at -= 1200;
  row.events[3].renderMs -= 1200;
  row.events[4].ruleId = "private";
  row.events[5].message = "private";
  row.events.pop();
  const result = speechReport([row]);
  const views = result.timing.recipients;
  expect(views?.map((v) => v.outcome)).toEqual([
    "missing_paint",
    "late",
    "recovered",
    "early",
    "mismatch",
    "on_time",
    "missing_receipt",
  ]);
  expect(views[0]).toMatchObject({ speechToFinalMs: 300, socketMs: 950 });
  expect(views[1]).toMatchObject({ displayMs: 2000, socketToDisplayMs: 1050 });
  expect(views[6]).toMatchObject({
    speechToFinalMs: 300,
    decisionMs: 590,
    recipient: "teammate",
  });
  expect(result.categoryOnly.timing.recipients[4].outcome).toBe("on_time");
  expect(JSON.stringify(views)).not.toContain("private");
});

test("missing receipts preserve uncertainty for split turns and incomplete decisions", () => {
  const row = timedSample();
  row.events = [];
  row.turns.push({ ...row.turns[2], uid: "private" });
  row.traces[4].incomplete = true;
  row.traces[7].surfaced = false;
  row.turns[9].state = "unresolved";
  const views = speechReport([row]).timing.recipients;
  expect(views?.map((v) => v.outcome)).toEqual([
    "ambiguous_source",
    "incomplete",
    "incomplete",
    "no_alert",
    "no_alert",
    "unresolved",
    "unresolved",
  ]);
  expect(views[0].speechToFinalMs).toBeUndefined();
});

test("grouped experiments cannot be pooled with controls", () => {
  const row = sample();
  expect(() =>
    speechReport([
      row,
      { ...row, experiments: { paired: true, evidence: true } },
    ])
  ).toThrow("Mixed replay configurations");
});

test("a decision with no socket delivery keeps measured timings, avoiding inferred dispatch", () => {
  const row = timedSample();
  const turn = row.turns[2];
  turn.revision = 1;
  const end = turn.startMs + turn.durationMs;
  row.events.shift();
  row.marks = [
    { stage: "confirmed", ch: 0, endSample: end * 16, at: end + 10 },
    { stage: "flush", ch: 0, endSample: end * 16, at: end + 140 },
    { stage: "start", uid: turn.uid, revision: 1, at: end + 220 },
    { stage: "finish", uid: turn.uid, revision: 1, at: end + 810 },
  ];
  expect(speechReport([row]).timing.recipients[0].measured).toEqual({
    confirmationMs: 10,
    bufferMs: 130,
    preparationMs: 80,
    decisionMs: 590,
  });
});

test("a paired audit identifies input differences without exposing private transcripts or event IDs", async () => {
  const { auditPair } = await import("./speech-pair.js");
  const { fixtureDigest } = await import("./speech-fixture.js");
  const control = {
    ...timedSample(),
    revision: "a".repeat(40),
    digest: fixtureDigest,
    profile: "deepgram-ember",
    channel: 0,
    embeddingMode: "outage",
    experiments: {
      paired: false,
      evidence: true,
      dualUrgent: false,
      commercialCues: false,
    },
    wordEvidence: [],
  };
  for (const t of control.turns) {
    t.text = "private";
  }
  const paired = structuredClone(control);
  paired.experiments.paired = true;
  paired.counters = {
    "pipeline.live_unverified_deadline_total": 2,
    private: 5,
  };
  paired.wordEvidence = [
    {
      amountEvidence: [
        { literalStatus: "format_change" },
        { literalStatus: "private" },
      ],
    },
  ];
  paired.stt[1].text = "new-private";
  paired.turns[3].durationMs -= 1;
  paired.turns[2].text = "another-private";
  paired.events[0].id = "private-id";
  paired.events[1].renderMs = undefined;
  const result = auditPair(control, paired);
  expect(result.control.evidence.literals).toBeNull();
  expect(result.paired.evidence.literals).toEqual({
    supported: 0,
    missing_source: 0,
    low_confidence: 0,
    format_change: 1,
    unknown: 1,
  });
  expect(result.paired.guards.live_unverified_deadline_total).toBe(2);
  expect(result.releaseEvidence).toBe(false);
  expect(result.inputs[0]).toMatchObject({ sameFinals: true, sameTurns: true });
  expect(result.inputs[1].sameFinals).toBe(false);
  expect(result.inputs[2].sameTurns).toBe(false);
  expect(result.inputs[3]).toMatchObject({
    sameTurns: false,
    sameTurnText: true,
    sameWordDiagnostics: false,
  });
  expect(result.control.issues.delivered).toBe(4);
  expect(result.paired.issues.delivered).toBe(3);
  expect(JSON.stringify(result)).not.toContain("private");
  for (const change of [
    { revision: "b".repeat(40) },
    { embeddingMode: "provider" },
    { digest: "b".repeat(64) },
    { experiments: { ...paired.experiments, commercialCues: true } },
  ]) {
    expect(() => auditPair(control, { ...paired, ...change })).toThrow();
  }
});
