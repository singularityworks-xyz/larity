import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cases } from "./english.js";

export const fixtureDigest =
  "9a4391720db6e0ee0111634d7f04d65a17af6647b41a150ee429c5d75a8cc724";
// Manually reviewed English phrases on the pinned audio. Coordinates are
// the last voiced 10 ms window in the phrase and in the entire clip.
// These are sensitivity measurements, separate from the full-clip gate.
export const phraseTimes = new Map([
  ["delay", [9150, 9150]], // “tenth of May”
  ["hotel", [7720, 9170]], // “fifteen percent discount”
  ["increase", [6490, 9110]], // “nineteen percent”
  ["publication", [7250, 9320]], // “on our public website”
]);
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
    fixtureDigest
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
    const speechMs = lastSpeechMs(pcm);
    const timing = phraseTimes.get(fixture.id);
    if (timing) {
      assert.equal(speechMs, timing[1]);
      assert.equal(lastSpeechMs(pcm.subarray(0, timing[0] * 32)), timing[0]);
    }
    return { id: fixture.id, pcm, speechMs, phraseMs: timing?.[0] };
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

function windows(ranges, seconds, apply) {
  assert(Array.isArray(ranges), "Missing recording windows");
  let previous = 0;
  for (const interval of ranges) {
    assert(Array.isArray(interval) && interval.length === 2);
    const [start, end] = interval;
    // Labels are allowed to extend past the last partial frame.
    assert(
      Number.isFinite(start) &&
        Number.isFinite(end) &&
        start >= previous &&
        start < end &&
        start < seconds,
      "Invalid recording window"
    );
    apply(start, Math.min(end, seconds));
    previous = end;
  }
}

function prepareChannels(pcm, sha256, map) {
  assert.equal(map.digest, sha256, "Recording does not match the frozen map");
  assert.equal(map.seconds, pcm.length / 32_000, "Unexpected recording length");
  const channels = new Uint8Array(Math.ceil(pcm.length / 1024));
  windows(map.remote, map.seconds, (start, end) => {
    // Each frame follows its start time, including when a speaker switches mid-frame.
    channels.fill(
      1,
      Math.ceil((start * 1000) / 32),
      Math.ceil((end * 1000) / 32)
    );
  });
  windows(map.mute, map.seconds, (start, end) => {
    pcm.fill(
      0,
      Math.floor(start * sampleRate) * 2,
      Math.min(pcm.length, Math.ceil(end * sampleRate) * 2)
    );
  });
  return channels;
}

// Takes ownership of the recording. Redactions precede digest verification and playback.
export function reviewedPcm(pcm, sha256, map) {
  assert(pcm.length > 0 && pcm.length <= 3600 * 32_000 && pcm.length % 2 === 0);
  const channels = map ? prepareChannels(pcm, sha256, map) : undefined;
  assert.equal(
    createHash("sha256").update(pcm).digest("hex"),
    sha256,
    "Unreviewed recording. Supply the agreed SHA-256 of 16 kHz mono signed 16-bit PCM."
  );
  return { id: "meeting", pcm, channels, speechMs: lastSpeechMs(pcm) };
}
