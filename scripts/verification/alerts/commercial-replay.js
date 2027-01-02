import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lastSpeechMs } from "./speech-fixture.js";

export const scripts = [
  ["direct", "We guarantee delivery by Friday."],
  [
    "exception",
    "We guarantee delivery by Friday.",
    "Unless the order changes.",
  ],
  ["exclusive", "No other provider can guarantee support like we can."],
  ["refusal", "We cannot guarantee delivery by Friday."],
  ["range", "We promise delivery in three to five days."],
  ["repair", "We promise free support.", "Actually, we cannot promise that."],
  ["clean", "We will provide free support."],
];
export const amountScripts = [
  ["amount", "We can offer 15%."],
  ["revised", "We can offer 15%.", "Sorry, I meant 5%."],
  [
    "conditional",
    "We promise delivery in three to five days.",
    "Unless the order changes.",
  ],
];
export const amountDigest =
  "cb5c8434f1d41f35a703b7f9ee4ab1823da5adce9966cbee0630df3dc994eed9";
function speech(text) {
  const input = execFileSync("espeak-ng", [
    "--stdout",
    "-v",
    "en-us",
    "-s",
    "152",
    text,
  ]);
  const pcm = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      "pipe:0",
      "-ar",
      "16000",
      "-ac",
      "1",
      "-f",
      "s16le",
      "-",
    ],
    { input }
  );
  return pcm.subarray(0, lastSpeechMs(pcm) * 32);
}
export function fixture(lines = scripts) {
  const labels = [];
  const chunks = [];
  let offset = 0;
  function append(buffer) {
    chunks.push(buffer);
    offset += buffer.length / 32;
  }
  append(Buffer.alloc(32 * 960));
  for (const [id, line, tail] of lines) {
    const start = offset;
    append(speech(line));
    const prefixEnd = offset;
    if (tail) {
      append(Buffer.alloc(32 * 320));
      append(speech(tail));
    }
    labels.push({
      id,
      start,
      end: offset,
      prefixEnd,
      continued: Boolean(tail),
      text: [line, tail].filter(Boolean).join(" "),
    });
    append(Buffer.alloc(32 * 2048));
  }
  append(Buffer.alloc(32 * ((32 - (offset % 32)) % 32)));
  const pcm = Buffer.concat(chunks);
  return {
    labels,
    pcm,
    digest: createHash("sha256").update(pcm).digest("hex"),
  };
}

const punctuation = /[^a-z0-9%]+/gu;
function normalize(value) {
  return value.toLowerCase().replace(punctuation, " ").trim();
}
function classify(entries, labels) {
  const byCase = new Map(labels.map((l) => [l, []]));
  let unassigned = 0;
  for (const t of entries) {
    const matches = labels.filter((l) => t.start < l.end && t.end > l.start);
    if (matches.length !== 1) {
      unassigned++;
      continue;
    }
    byCase.get(matches[0]).push(t);
  }
  return { byCase, unassigned };
}

// Retrospective upper bound only. The labeled last word is unavailable
// online, and exact text alone cannot validate a decision or its evidence.
function preparation(label, partials, final) {
  let wordLeadMs = 0,
    exactLeadMs = 0,
    quietLeadMs = 0;
  if (final) {
    for (const p of partials) {
      if (p.at >= final.at) {
        continue;
      }
      const lead = final.at - p.at;
      if (normalize(p.text) === normalize(final.text)) {
        wordLeadMs = Math.max(wordLeadMs, lead);
      }
      if (
        p.text !== final.text ||
        !Number.isSafeInteger(p.voice) ||
        p.voice < 0 ||
        p.voice !== final.voice ||
        !Number.isSafeInteger(p.channel) ||
        ![0, 1].includes(p.channel) ||
        Math.floor(p.voice / 1000) !== p.channel ||
        p.voice % 1000 === 999 ||
        p.channel !== final.channel
      ) {
        exactLeadMs = 0;
      } else {
        exactLeadMs = Math.max(exactLeadMs, lead);
      }
    }
    quietLeadMs = Math.max(
      0,
      Math.min(exactLeadMs, final.at - label.sent - 192)
    );
  }
  return { partials: partials.length, wordLeadMs, exactLeadMs, quietLeadMs };
}

export function score(labels, finals, turns, partials = []) {
  const interim = classify(partials, labels);
  const a = classify(finals, labels);
  const b = classify(turns, labels);
  const cases = labels.map((label) => {
    const parts = a.byCase.get(label);
    const rows = b.byCase.get(label);
    const words =
      normalize(rows.map((t) => t.text).join(" ")) === normalize(label.text);
    const providerWords =
      normalize(parts.map((t) => t.text).join(" ")) === normalize(label.text);
    const drained = rows.some((t) => t.drained);
    const early = rows.some((t) => t.at < label.sent);
    const split = rows.length > 1;
    const finalMs = parts.at(-1)?.at - label.sent;
    const turnMs = rows[0]?.at - label.sent;
    const usable =
      words &&
      providerWords &&
      !drained &&
      !split &&
      !early &&
      finalMs >= 0 &&
      turnMs >= finalMs;
    return {
      id: label.id,
      preparation: preparation(
        label,
        interim.byCase.get(label),
        usable && parts.length === 1 ? parts[0] : undefined
      ),
      continued: label.continued,
      ...(rows.some((t) => t.credited) ? { credited: true } : {}),
      finals: parts.length,
      cueFlushes: parts.filter((t) => t.cueFlush).length,
      resumed: parts.filter((t) => t.resumed).length,
      turns: rows.length,
      words,
      providerWords,
      drained,
      split,
      early,
      usable,
      ...(usable ? { finalMs, turnMs } : {}),
    };
  });
  return {
    unassignedPartials: interim.unassigned,
    unassigned: a.unassigned + b.unassigned,
    cases,
  };
}

export const digest =
  "28b79df46ff0922310084ff8352a042adf8b4d86e931dc9b5ea47a002a1cdade";
