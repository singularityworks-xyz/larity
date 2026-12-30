import { expect, test } from "bun:test";
import {
  commercialCases,
  commercialProfile,
  commercialRules,
  scheduleClips,
} from "./commercial-profile.js";
import { digest } from "./commercial-replay.js";
import { speechReport } from "./speech-report.js";

test("the desktop schedule reconstructs the pinned stream including inter-case pauses", () => {
  const pcm = Buffer.alloc(1024 * 10);
  pcm.fill(34, 2000, 4000);
  pcm.fill(12, 6200, 8100);
  const labels = [
    { id: "first", start: 60, end: 125 },
    { id: "second", start: 193, end: 254 },
  ];
  const { clips, frames } = scheduleClips(pcm, labels);
  const output = Buffer.alloc(frames * 1024);
  for (const clip of clips) {
    clip.pcm.copy(output, clip.first * 1024);
    expect(clip.speechMs).toBeGreaterThan(clip.pcm.length / 32 - 32);
  }
  expect(frames).toBe(10);
  expect(output.equals(pcm)).toBe(true);
  pcm[0] = 3;
  expect(() => scheduleClips(pcm, labels)).toThrow();
});

function sample() {
  const r = {
    profile: commercialProfile,
    digest,
    mode: "grouped",
    channel: 0,
    language: "en",
    frames: 1088,
    counters: {},
    cases: [],
    events: [],
    turns: [],
    traces: [],
    faults: [],
  };
  for (const [i, c] of commercialCases.entries()) {
    const startMs = 1000 + i * 4500;
    const endMs = startMs + 2000;
    r.cases.push({ id: c.id, startMs, endMs, lastFrameMs: endMs + 20 });
    r.turns.push({
      uid: c.id,
      ch: 0,
      startMs,
      durationMs: 2000,
      revision: 1,
      state: "complete",
      verified: true,
    });
    r.traces.push({ uid: c.id });
    for (const risk of c.expected) {
      const rule = commercialRules.find((g) => g.id === risk.ruleId);
      for (const viewer of risk.recipient === "team"
        ? ["speaker", "teammate"]
        : ["speaker"]) {
        r.events.push({
          type: "alert",
          dualUrgent: false,
          id: c.id,
          uid: c.id,
          viewer,
          rule: rule.name,
          scope: "organization",
          ruleId: rule.id,
          configured: rule.severity,
          severity: risk.critical ? "critical" : "high",
          category: risk.category,
          at: endMs + 900,
          renderMs: endMs + 1000,
        });
      }
    }
  }
  return r;
}
test("four obligations require five individual paints and the correct policy reference", () => {
  const row = sample();
  expect(speechReport([row]).issues).toMatchObject({
    expected: 4,
    delivered: 4,
  });
  expect(speechReport([row]).live.correct).toBe(5);
  row.events.at(-1).renderMs = undefined;
  expect(speechReport([row]).issues.delivered).toBe(3);
  row.events[0].ruleId = "unknown";
  expect(speechReport([row]).issues.delivered).toBe(2);
  row.digest = "unreviewed";
  expect(() => speechReport([row])).toThrow();
});

test("a personal warning cannot earn credit from an unverified commercial source", () => {
  const row = sample();
  row.turns[0].verified = false;
  expect(speechReport([row]).issues.delivered).toBe(3);
});

test("desktop diagnostics isolate one switch and discard private fields", async () => {
  const { compareDesktop } = await import("./commercial-desktop-report.js");
  const a = {
    ...sample(),
    revision: "a".repeat(40),
    reference: "test",
    cueEndpoints: false,
    embeddingMode: "outage",
    integrity: {
      speakerSignals: true,
      receipts: true,
      durable: true,
      recorded: true,
      isolated: true,
    },
    experiments: {
      paired: true,
      evidence: true,
      commercialCues: false,
      dualUrgent: false,
    },
  };
  a.turns[0].text = "sensitive";
  a.counters["pipeline.live_assurance_sensitive_total"] = 1;
  const b = structuredClone(a);
  b.experiments.commercialCues = true;
  b.turns[0].state = "deferred";
  const report = compareDesktop(a, b);
  expect(report.arms[0].layoutPackets).toBe(5);
  expect(report.arms[0].requiredLatency).toEqual({ p50: 1000, p95: 1000 });
  const missing = structuredClone(b);
  missing.events.at(-1).renderMs = undefined;
  expect(compareDesktop(a, missing).arms[1]).toMatchObject({
    p95: 1000,
    requiredLatency: { p95: null },
    issues: { requiredLatency: { p95: null } },
  });
  b.events[0].dualUrgent = true;
  expect(() => compareDesktop(a, b)).toThrow("layout");
  b.events[0].dualUrgent = false;
  expect(report.displayBoundary).toBe("unverified");
  a.reference =
    "last active 10 ms audio window at -40 dBFS to full warning reason after double animation frame";
  expect(() => compareDesktop(a, b)).toThrow();
  b.reference = a.reference;
  expect(compareDesktop(a, b).displayBoundary).toBe("full_reason");
  expect(report.change).toBe("commercialCues");
  expect(report.arms[1].pending).toBe(1);
  expect(JSON.stringify(report)).not.toContain("sensitive");
  b.experiments.dualUrgent = true;
  expect(() => compareDesktop(a, b)).toThrow();
  a.experiments.dualUrgent = true;
  b.revision = "b".repeat(40);
  expect(() => compareDesktop(a, b)).toThrow();
});

test("measured desktop replays retain the reason geometry and reject clipped timestamps", async () => {
  const { speechDisplayReference } = await import("./display.js");
  const row = { ...sample(), reference: speechDisplayReference };
  expect(() => speechReport([row])).toThrow("reason visibility");
  const reasonBox = {
    width: 190,
    height: 34,
    visibleWidth: 190,
    visibleHeight: 34,
  };
  for (const e of row.events) {
    e.reasonBox = { ...reasonBox };
  }
  expect(speechReport([row]).runs[0].events[0].reasonBox).toEqual(reasonBox);
  row.events.at(-1).reasonBox.visibleHeight = 15;
  expect(() => speechReport([row])).toThrow("reason visibility");
  row.events.at(-1).renderMs = undefined;
  row.events.at(-1).reasonBox = undefined;
  expect(speechReport([row]).issues.delivered).toBe(3);
});

test("a standalone refusal must precede all promises and cannot be pooled with the prior script", async () => {
  const { refusalFirstDigest } = await import("./commercial-profile.js");
  const row = sample();
  row.digest = refusalFirstDigest;
  expect(() => speechReport([row])).toThrow();
  const ids = [
    "refusal",
    "direct",
    "exception",
    "exclusive",
    "range",
    "repair",
    "clean",
  ];
  for (const [i, id] of ids.entries()) {
    row.cases[i].id = id;
    row.turns[i].uid = id;
    for (const event of row.events.filter((e) => e.uid === id)) {
      event.at = row.cases[i].endMs + 900;
      event.renderMs = event.at + 100;
    }
  }
  expect(speechReport([row]).live.correct).toBe(5);
  expect(() => speechReport([row, sample()])).toThrow("Mixed replay");
});

test("amount desktop replay requires both recipients and excludes a corrected discount and a qualified range", async () => {
  const { amountDigest, amountScripts } = await import("./commercial-replay");
  const { compareDesktop } = await import("./commercial-desktop-report");
  const r = {
    ...sample(),
    digest: amountDigest,
    frames: 552,
    revision: "d".repeat(40),
    reference: "test",
    cueEndpoints: false,
    embeddingMode: "outage",
    integrity: {
      speakerSignals: true,
      receipts: true,
      durable: true,
      recorded: true,
      isolated: true,
    },
    experiments: {
      paired: true,
      evidence: true,
      commercialCues: true,
      dualUrgent: true,
      holdAmount: true,
    },
    marks: [],
  };
  r.cases.length = 3;
  r.turns.length = 3;
  for (const [i, [id, ...parts]] of amountScripts.entries()) {
    r.cases[i].id = id;
    r.turns[i].uid = id;
    r.turns[i].text = parts.join(" ");
  }
  r.events = r.events.slice(-2).map((e) => ({
    ...e,
    uid: "amount",
    id: "amount",
    dualUrgent: true,
    ruleId: "discount",
    rule: "Discount limit",
    at: 3800,
    renderMs: 4000,
  }));
  const b = structuredClone(r);
  b.experiments.holdAmount = false;
  b.marks.push({ stage: "merger_release", uid: "amount", silenceCredit: true });
  const report = compareDesktop(r, b);
  expect(report.change).toBe("holdAmount");
  expect(report.arms[1].cases[0]).toMatchObject({
    matchedWords: true,
    credited: true,
  });
  expect(report.arms[1].correct).toBe(2);
  b.turns[0].text = "We can offer 15.";
  expect(compareDesktop(r, b).arms[1].cases[0].matchedWords).toBe(false);
  b.events.pop();
  expect(speechReport([b]).issues.delivered).toBe(0);
  r.marks = b.marks;
  expect(() => compareDesktop(r, b)).toThrow("control");
});

test("only a verified hotel edit can withdraw the original alert after an unrelated library repair", async () => {
  const { subjectDigest, subjectScripts } = await import(
    "./commercial-profile"
  );
  const r = { ...sample(), digest: subjectDigest, frames: 553 };
  r.cases.length = 3;
  r.turns.length = 3;
  for (const [i, [id, ...parts]] of subjectScripts.entries()) {
    r.cases[i].id = id;
    r.turns[i].uid = id;
    r.turns[i].text = parts.join(" ");
  }
  r.turns[2].corrections = [{ utteranceId: "hotel", claimIndex: 0 }];
  r.events = r.events.slice(-2).map((e) => ({
    ...e,
    uid: "hotel",
    id: "original",
    claimIndex: 0,
    ruleId: "discount",
    rule: "Discount limit",
    at: 3800,
    renderMs: 4000,
  }));
  const removals = r.events.map(({ id, viewer }) => ({
    id,
    viewer,
    type: "alert_retracted",
    at: 12_500,
  }));
  const audit = () => speechReport([r]).live;
  expect(audit().missedWithdrawals).toBe(2);
  r.events.push(...removals);
  expect(audit()).toMatchObject({
    correct: 2,
    missedWithdrawals: 0,
    wrongWithdrawals: 0,
  });
  const screens = () => speechReport([r]).runs[0].removals;
  expect(screens().map((m) => m.status)).toEqual(["unverified", "unverified"]);
  const removed = { status: "removed", at: 12_550 };
  removals[0].removal = removed;
  removals[1].removal = { status: "already_absent", at: 12_555 };
  expect(screens()).toEqual([
    {
      recipient: "speaker",
      status: "removed",
      displayMs: 12_550 - r.cases[2].endMs,
    },
    { recipient: "teammate", status: "already_absent", displayMs: null },
  ]);
  for (const at of [12_499, Number.NaN, null]) {
    removals[0].removal = { status: "removed", at };
    expect(screens()[0].status).toBe("unverified");
  }
  removals[0].removal = removed;
  for (const patch of [
    { at: 8100 },
    { id: "foreign" },
    { viewer: "speaker" },
    { wrongRecipient: true },
    { wrongSession: true },
  ]) {
    r.events[3] = { ...removals[1], ...patch };
    expect(screens()[1].status).toBe("unverified");
    expect(audit()).toMatchObject({
      missedWithdrawals: 1,
      wrongWithdrawals: 1,
    });
  }
  r.events[3] = removals[1];
  r.turns[2].corrections[0].utteranceId = "library";
  expect(audit()).toMatchObject({ missedWithdrawals: 2, wrongWithdrawals: 2 });
});
