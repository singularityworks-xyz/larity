import { expect, test } from "bun:test";
import { meetingReport } from "./meeting-report.js";

function sample() {
  const event = {
    id: "id1",
    uid: "t",
    viewer: "speaker",
    type: "alert",
    category: "missing_clarity",
    routing: "shared",
    at: 5000,
    renderMs: 5042,
    message: "sensitive",
    severity: "medium",
  };
  return {
    profile: "reviewed-meeting",
    mode: "grouped",
    language: "en",
    frames: 400,
    channel: 1,
    counters: {},
    digest: "fixture",
    integrity: { durable: true, recorded: true, isolated: true },
    cases: [{ id: "meeting", first: 47, startMs: 1504 }],
    turns: [
      {
        revision: 1,
        uid: "t",
        ch: 1,
        startMs: 2000,
        durationMs: 1000,
        state: "complete",
        text: "sensitive",
      },
      {
        revision: 2,
        uid: "t",
        startMs: 2000,
        durationMs: 1000,
        text: "sensitive",
      },
    ],
    stt: [],
    traces: [],
    faults: [],
    events: [event, { ...event, viewer: "teammate", renderMs: 5053 }],
  };
}
test("one issue across two displays, immutable turn revision and no user text in evidence", () => {
  const data = meetingReport(sample());
  expect(data.issues).toHaveLength(1);
  expect(data.issues[0]).toMatchObject({
    sourceStartMs: 496,
    sourceEndMs: 1496,
    displayMs: [3538, 3549],
    category: "missing_clarity",
    completeLiveDisplay: true,
  });
  expect(data.states).toEqual({ complete: 1 });
  expect(data.displays).toBe(2);
  expect(data.duplicateDeliveries).toBe(0);
  expect(data.deliveryErrors).toBe(0);
  expect(JSON.stringify(data)).not.toContain("sensitive");
});
test("exposes lost displays, duplicates, wrong recipients and unmatched withdrawals without inferring a successful match", () => {
  const data = sample();
  data.events[1].renderMs = undefined;
  data.events.push(
    { ...data.events[0], wrongRecipient: true },
    { id: "unknown", type: "alert_retracted", viewer: "speaker" }
  );
  const result = meetingReport(data);
  expect(result.duplicateDeliveries).toBe(1);
  expect(result.deliveryErrors).toBe(1);
  expect(result.missingDisplays).toBe(1);
  expect(result.withdrawals).toBe(1);
  expect(result.releaseEvidence).toBe(false);
});

test("a lost shared packet counts as a missing viewer even when every observed packet painted", () => {
  const row = sample();
  row.events.pop();
  const report = meetingReport(row);
  expect(report.displays).toBe(1);
  expect(report.missingDisplays).toBe(1);
  row.events.push({ ...row.events[0] });
  expect(meetingReport(row).missingDisplays).toBe(1);
  row.events.pop();
  Object.assign(row.events[0], {
    category: "risky_commitment",
    routing: "personal",
  });
  expect(meetingReport(row).missingDisplays).toBe(0);
  expect(meetingReport(row).issues[0].completeLiveDisplay).toBe(true);
  row.events.push({ ...row.events[0], viewer: "teammate" });
  expect(meetingReport(row).issues[0].completeLiveDisplay).toBe(false);
});

test("two paints cannot hide a conflicting, recovered or misdirected second delivery", () => {
  for (const invalid of [
    { uid: "other" },
    { claimIndex: 2 },
    { category: "information_risk" },
    { severity: "low" },
    { routing: "personal" },
    { configured: "WARNING", ruleId: "different" },
    { wrongSession: true },
    { wrongRecipient: true },
    { recovered: true },
    { renderMs: 4000 },
  ]) {
    const data = sample();
    Object.assign(data.events[1], invalid);
    const { issues } = meetingReport(data);
    expect(issues[0].completeLiveDisplay).toBe(false);
    expect(issues[0].recovered).toBe(!!invalid.recovered);
  }
});

test("a duplicate or a missing, foreign or unfinished source voids live credit", () => {
  for (const invalid of [
    { ch: 0 },
    { state: "recovered" },
    { state: "unresolved" },
    { uid: "other" },
  ]) {
    const row = sample();
    Object.assign(row.turns[0], invalid);
    expect(meetingReport(row).issues[0].completeLiveDisplay).toBe(false);
  }
  const row = sample();
  row.events.push({ ...row.events[0] });
  expect(meetingReport(row).issues[0].completeLiveDisplay).toBe(false);
});

test("mixed-channel replays preserve attribution and never credit an unverified host", () => {
  const data = sample();
  data.channel = undefined;
  data.frozenMeeting = "gu";
  data.startUtc = "2026-12-29T17:25:49.410Z";
  const turn = data.turns[0];
  turn.ch = 0;
  turn.verified = false;
  const result = meetingReport(data);
  expect(result.issues[0].completeLiveDisplay).toBe(false);
  expect(result).toMatchObject({
    frozenMeeting: "gu",
    startUtc: data.startUtc,
  });
  turn.verified = true;
  expect(meetingReport(data).issues[0]).toMatchObject({
    sourceChannel: 0,
    verifiedHost: true,
    completeLiveDisplay: true,
  });
  turn.ch = 2;
  expect(meetingReport(data).issues[0].completeLiveDisplay).toBe(false);
});

test("local replay clocks separate provider confirmation, flush, decision and each receipt", () => {
  const row = sample();
  row.marks = [
    { stage: "confirmed", ch: 1, endSample: 48_000, at: 3100 },
    { stage: "flush", ch: 1, endSample: 48_000, at: 3320 },
    { stage: "start", uid: "t", revision: 1, at: 3520 },
    { stage: "finish", uid: "t", revision: 1, at: 4900 },
  ];
  row.events[1].renderMs = undefined;
  row.events[1].at += 10;
  const issue = () => meetingReport(row).issues[0];
  expect(issue().stages?.[0]).toEqual({
    recipient: "speaker",
    confirmationMs: 100,
    bufferMs: 220,
    preparationMs: 200,
    decisionMs: 1380,
    dispatchMs: 100,
    socketToDisplayMs: 42,
  });
  expect(issue().stages[1]).toEqual({
    recipient: "teammate",
    confirmationMs: 100,
    bufferMs: 220,
    preparationMs: 200,
    decisionMs: 1380,
    dispatchMs: 110,
  });
  row.marks[3].revision = 2;
  expect(issue().stages[0].decisionMs).toBeUndefined();
  row.marks.push({ ...row.marks[0] });
  expect(issue().stages[0].confirmationMs).toBeUndefined();
  row.marks[1].at = 4000;
  expect(issue().stages[0].preparationMs).toBeUndefined();
});

test("the meeting clock retains a required viewer even without a socket receipt", () => {
  const row = sample();
  row.marks = [
    { stage: "start", uid: "t", revision: 1, at: 3520 },
    { stage: "finish", uid: "t", revision: 1, at: 4900 },
  ];
  row.events.pop();
  expect(meetingReport(row).issues[0].stages[1]).toEqual({
    recipient: "teammate",
    decisionMs: 1380,
    missingReceipt: true,
  });
});
