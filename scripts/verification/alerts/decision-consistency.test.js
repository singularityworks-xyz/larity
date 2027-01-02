import { expect, test } from "bun:test";
import { CueEndpoint } from "../../../packages/stt/src/deepgram/streaming/cue-endpoint";
import { measure } from "./cue-sensitivity.js";
import { samples } from "./decision-consistency.js";

test("compare only preceding speech and isolate control edits from the original", () => {
  const turns = [0, 236_000, 1_210_000, 1_220_000, 1_244_000, 1_270_000].map(
    (startMs, i) => ({
      ch: 1,
      revision: 1,
      startMs: startMs + 32,
      durationMs: 1000,
      text: String(i),
      uid: String(i),
    })
  );
  const [first, second, assigned, resolved] = samples({
    digest: "8ba807a5e9428c8f755554f70f578acf499de889ad792b2f67814335c7210bbe",
    cases: [{ first: 1 }],
    turns,
  });
  expect(first.ctx.utterance).toBe("1");
  expect(first.ctx.recentUtterances.map((t) => t.text)).toEqual(["0"]);
  expect(second.ctx.recentUtterances.map((t) => t.text)).toEqual([
    "0",
    "1",
    "2",
    "3",
  ]);
  expect(assigned.ctx.recentUtterances[0].text).toContain("own");
  expect(resolved.ctx.recentUtterances.at(-1).text).toContain("closed");
});
test("cue sweep measures requests after speech, including phase shifts", () => {
  const pcm = Buffer.alloc(32_000 * 3);
  const cue = { text: "Over to you, Jo. 3.", end: 1700 };
  expect(measure(CueEndpoint, pcm, cue, 0).requests).toBe(0);
  pcm.fill(18, 0, cue.end * 32);
  expect(measure(CueEndpoint, pcm, cue, 0).requests).toBe(32);
  expect(measure(CueEndpoint, pcm, cue, 640).requests).toBe(0);
});

test("long replay includes older policy hints while respecting the live speech window", () => {
  const turns = [
    0, 235_000, 236_000, 1_100_000, 1_200_000, 1_230_000, 1_244_000, 1_300_000,
  ].map((startMs, i) => ({
    ch: 1,
    revision: 1,
    startMs,
    durationMs: 1000,
    uid: String(i),
    text: i === 0 ? "We have a security policy." : String(i),
  }));
  const [, handoff] = samples(
    {
      digest:
        "8ba807a5e9428c8f755554f70f578acf499de889ad792b2f67814335c7210bbe",
      cases: [{ first: 0 }],
      turns,
    },
    false,
    true
  );
  expect(handoff.ctx.recentUtterances.map((t) => t.text)).toEqual(["4", "5"]);
  expect(handoff.ctx.relevantConstraints.map((c) => c.value)).toEqual([
    "We have a security policy.",
  ]);
});
