import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CueEndpoint } from "../../../packages/stt/src/deepgram/streaming/cue-endpoint";

const frameMs = 32;
const bytesPerMs = 32;

// Simulate receipt of a single complete interim result at a known offset.
// A successful request only measures endpoint eligibility, never ASR latency.
export function measure(Detector, pcm, fixture, delay, onRequest) {
  const times = [];
  for (let phase = 0; phase < frameMs; phase++) {
    const detector = new Detector();
    const start = fixture.end - 1024 - phase;
    let injected = false;
    for (let at = start; at < fixture.end + 640; at += frameMs) {
      const next = at + frameMs;
      const sent = detector.sent(
        pcm.subarray(at * bytesPerMs, next * bytesPerMs)
      );
      if (sent) {
        times.push(next - fixture.end);
        onRequest?.(detector, next);
        break;
      }
      if (!injected && next >= fixture.end + delay) {
        injected = true;
        if (detector.partial(fixture.text, (fixture.end - start) / 1000, 0)) {
          times.push(next - fixture.end);
          onRequest?.(detector, next);
          break;
        }
      }
    }
  }
  return {
    delay,
    requests: times.length,
    minMs: times.length ? Math.min(...times) : null,
    maxMs: times.length ? Math.max(...times) : null,
  };
}

if (import.meta.main) {
  const pcm = readFileSync(process.argv[2]);
  const digest = createHash("sha256").update(pcm).digest("hex");
  assert.equal(
    digest,
    "8ba807a5e9428c8f755554f70f578acf499de889ad792b2f67814335c7210bbe"
  );
  const { CueEndpoint: Previous } = await import(
    join(process.argv[3], "packages/stt/src/deepgram/streaming/cue-endpoint.ts")
  );
  const fixtures = [
    {
      name: "deferral",
      end: 236_450,
      text: "We should talk about it separately.",
    },
    { name: "handoff", end: 1_244_110, text: "So back to you, Alex." },
    { name: "numbered", end: 1_244_110, text: "So back to you, Alex. 10." },
    {
      name: "conditional",
      end: 236_450,
      text: "We should talk about it separately if needed.",
    },
  ];
  const results = [];
  for (const fixture of fixtures) {
    for (const [version, Detector] of [
      ["previous", Previous],
      ["current", CueEndpoint],
    ]) {
      results.push({
        version,
        cue: fixture.name,
        measurements: [0, 96, 128, 160, 192, 224, 320].map((delay) =>
          measure(Detector, pcm, fixture, delay)
        ),
      });
    }
  }
  console.log(
    JSON.stringify({ digest, frameMs, phases: frameMs, results }, null, 2)
  );
}
