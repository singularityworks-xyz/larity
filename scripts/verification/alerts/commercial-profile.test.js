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
