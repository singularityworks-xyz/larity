import { expect, test } from "bun:test";
import { pinReplay, replayFor } from "./replay";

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
    pinReplay("replay", flags);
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
