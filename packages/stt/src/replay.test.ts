import { expect, test } from "bun:test";
import {
  beginReplayDecision,
  beginReplayWait,
  pinReplay,
  replayFor,
} from "./replay";

test("isolated replay flags cannot enable other meetings, change mid-session or run on production", () => {
  const settings = {
    NODE_ENV: "test",
    LARITY_RELEASE: "fixture",
    LIVE_ALERT_MODE: "grouped",
    DEEPGRAM_STREAM_LANGUAGE: "en",
  };
  const before = Object.keys(settings).map(
    (key) => [key, process.env[key]] as const
  );
  const flags = {
    evidence: true,
    paired: true,
    dualUrgent: false,
    commercialCues: false,
  };
  try {
    Object.assign(process.env, settings, { NODE_ENV: "production" });
    expect(() => pinReplay("replay", flags)).toThrow("isolated");
    Object.assign(process.env, settings);
    expect(() => pinReplay("replay", { ...flags, evidence: false })).toThrow(
      "word evidence"
    );
    const marks: unknown[] = [];
    pinReplay("replay", { ...flags, mark: (m) => marks.push(m) });
    const turn = {
      sessionId: "replay",
      utteranceId: "u",
      revision: 1,
      text: "private",
    };
    expect(beginReplayDecision(false, turn)).toBeUndefined();
    expect(
      beginReplayDecision(true, { ...turn, sessionId: "other" })
    ).toBeUndefined();
    const finish = beginReplayDecision(true, turn);
    turn.revision = 2;
    finish?.();
    expect(marks).toEqual([
      { stage: "start", uid: "u", revision: 1 },
      { stage: "finish", uid: "u", revision: 1 },
    ]);
    expect(beginReplayWait("other", "u", 1350)).toBeUndefined();
    const fired = beginReplayWait("replay", "u", 1350);
    const release = fired?.();
    expect(marks).toHaveLength(2);
    release?.();
    expect(marks[2]).toMatchObject({
      stage: "merger_release",
      uid: "u",
      scheduledMs: 1350,
      timerMs: expect.any(Number),
      queueMs: expect.any(Number),
    });
    flags.paired = false;
    expect(replayFor("replay")?.paired).toBe(true);
    expect(replayFor("other")).toBeUndefined();
    expect(() => pinReplay("replay", flags)).toThrow("single");
  } finally {
    for (const [key, value] of before) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
});
