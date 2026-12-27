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
    counters: {},
    digest: "fixture",
    integrity: { durable: true, recorded: true, isolated: true },
    cases: [{ id: "meeting", first: 47, startMs: 1504 }],
    turns: [
      {
        revision: 1,
        uid: "t",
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
});
