import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CueEndpoint } from "../../../packages/stt/src/deepgram/streaming/cue-endpoint";
import { measure } from "./cue-sensitivity.js";
import { cases } from "./english.js";
import { decodeFixture, fixtureDigest, phraseTimes } from "./speech-fixture.js";

class Commercial extends CueEndpoint {
  constructor() {
    super({ commercial: true, transitions: false });
  }
}
const replyMs = [64, 256, 512];
const delays = [0, 96, 192, 320, 480];
const bytesPerMs = 32;

// Each trial gets a new detector. After the request, feed actual audio up
// to the hypothetical reply and check whether the speaker has resumed.
export function simulate({ pcm, end, text }, delay) {
  const uninterrupted = [];
  let result;
  for (const wait of replyMs) {
    let count = 0;
    result = measure(
      Commercial,
      pcm,
      { end, text },
      delay,
      (detector, next) => {
        assert((next + wait) * bytesPerMs <= pcm.length);
        detector.sent(
          pcm.subarray(next * bytesPerMs, (next + wait) * bytesPerMs)
        );
        if (detector.takeRequest()?.invalid === false) {
          count++;
        }
      }
    );
    uninterrupted.push(count);
  }
  return { ...result, uninterrupted };
}

const endings = new Map([
  ["delay", "May."],
  ["hotel", "discount"],
  ["increase", "nineteen percent"],
  ["publication", "public website"],
]);
function trial(clip) {
  const { id, phraseMs: end } = clip;
  const text = cases.find((c) => c.id === id).text;
  const marker = endings.get(id);
  assert(
    marker &&
      text.indexOf(marker) >= 0 &&
      text.indexOf(marker) === text.lastIndexOf(marker)
  );
  const phrase = text.slice(0, text.indexOf(marker) + marker.length);
  const prefix = phrase.endsWith(".") ? phrase : `${phrase}.`;
  const pcm = Buffer.concat([clip.pcm, Buffer.alloc(bytesPerMs * 1200)]);
  const run = (proposal) =>
    delays.map((delay) => simulate({ pcm, end, text: proposal }, delay));
  return {
    id,
    reviewedPrefix: run(prefix),
    positiveControl: run("We guarantee delivery by Friday."),
  };
}

if (import.meta.main) {
  const clips = decodeFixture(readFileSync(process.argv[2], "utf8"));
  console.log(
    JSON.stringify(
      {
        releaseEvidence: false,
        digest: fixtureDigest,
        phases: 32,
        frameMs: 32,
        replyMs,
        results: clips.filter((c) => phraseTimes.has(c.id)).map(trial),
      },
      null,
      2
    )
  );
}
