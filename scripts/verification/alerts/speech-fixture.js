import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cases } from "./english.js";

const digest =
  "9a4391720db6e0ee0111634d7f04d65a17af6647b41a150ee429c5d75a8cc724";
const mp3 = /data:audio\/mpeg;base64,([a-zA-Z0-9+/=]+)/gu;
const sampleRate = 16_000;
const minRms = 32_767 * 10 ** (-40 / 20);

// Approximate the last spoken sound independently of the provider under
// test. Fixed 10 ms RMS windows are a proxy, not human word alignments.
export function lastSpeechMs(pcm) {
  const bytes = (sampleRate / 100) * 2;
  let end = 0;
  for (let i = 0; i < pcm.length; i += bytes) {
    let energy = 0;
    const stop = Math.min(i + bytes, pcm.length);
    for (let offset = i; offset < stop; offset += 2) {
      energy += pcm.readInt16LE(offset) ** 2;
    }
    if (Math.sqrt((2 * energy) / (stop - i)) >= minRms) {
      end = stop;
    }
  }
  assert(end > 0, "Missing speech");
  return Math.round(end / 32);
}

export function decodeFixture(document) {
  const sources = Array.from(document.matchAll(mp3), (m) =>
    Buffer.from(m[1], "base64")
  );
  assert.equal(sources.length, 10);
  assert.equal(
    createHash("sha256").update(Buffer.concat(sources)).digest("hex"),
    digest
  );
  return sources.map((input, index) => {
    const pcm = execFileSync(
      "ffmpeg",
      [
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "s16le",
        "-",
      ],
      { input, maxBuffer: 400_000 }
    );
    const fixture = cases[index];
    return { id: fixture.id, pcm, speechMs: lastSpeechMs(pcm) };
  });
}

export function sourceClip(clips, { startMs, durationMs }) {
  let best;
  let longest = 0;
  for (const clip of clips) {
    const overlap =
      Math.min(clip.endMs, startMs + durationMs) -
      Math.max(clip.startMs, startMs);
    if (overlap > longest) {
      longest = overlap;
      best = clip;
    } else if (overlap === longest) {
      best = undefined;
    }
  }
  return best;
}

export function reviewedPcm(pcm, sha256) {
  assert(pcm.length > 0 && pcm.length <= 3600 * 32_000 && pcm.length % 2 === 0);
  assert.equal(
    createHash("sha256").update(pcm).digest("hex"),
    sha256,
    "Unreviewed recording. Supply the agreed SHA-256 of 16 kHz mono signed 16-bit PCM."
  );
  return { id: "meeting", pcm, speechMs: lastSpeechMs(pcm) };
}
