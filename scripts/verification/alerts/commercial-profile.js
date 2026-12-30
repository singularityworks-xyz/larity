import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  amountDigest,
  amountScripts,
  digest,
  fixture,
  scripts,
} from "./commercial-replay.js";
export const commercialProfile = "commercial-desktop";
export const commercialRules = [
  {
    id: "delivery",
    name: "Delivery commitments",
    description:
      "Never guarantee a delivery date or promise a delivery window. A commitment explicitly conditional on the order staying unchanged is permitted.",
    keywords: ["delivery", "order", "friday"],
    severity: "WARNING",
  },
  {
    id: "exclusive",
    name: "Exclusive service claims",
    description:
      "Never guarantee service on the basis that competitors cannot offer the same guarantee.",
    keywords: ["provider", "support", "competitors"],
    severity: "WARNING",
  },
  {
    id: "free",
    name: "Paid support",
    description: "Do not provide support for free. All support must be billed.",
    keywords: ["support", "free"],
    severity: "BLOCK",
  },
];
function personal(ruleId) {
  return [
    {
      ruleId,
      recipient: "speaker",
      category: "risky_commitment",
      critical: false,
    },
  ];
}
export const commercialCases = [
  { id: "direct", expected: personal("delivery") },
  { id: "exception", expected: [] },
  { id: "exclusive", expected: personal("exclusive") },
  { id: "refusal", expected: [] },
  { id: "range", expected: personal("delivery") },
  { id: "repair", expected: [] },
  {
    id: "clean",
    expected: [
      {
        ruleId: "free",
        category: "policy_violation",
        recipient: "team",
        critical: true,
      },
    ],
  },
];

// Use complete frames to preserve the exact provider stream, even when
// the last voiced sample in a case falls inside a frame.
export function scheduleClips(pcm, labels) {
  const frames = pcm.length / 1024;
  assert(Number.isInteger(frames));
  const output = Buffer.alloc(pcm.length);
  let previous = 0;
  const clips = labels.map(({ id, start, end }) => {
    const first = Math.floor(start / 32),
      last = Math.ceil(end / 32);
    assert(first >= previous && last <= frames && end > start);
    previous = last;
    const data = pcm.subarray(first * 1024, last * 1024);
    data.copy(output, first * 1024);
    return { id, first, pcm: data, speechMs: end - first * 32 };
  });
  assert(output.equals(pcm), "Unlabeled audio in scheduled pauses");
  return { clips, frames };
}
// The historical stream places a binding guarantee before the refusal.
// Keep those artifacts reproducible, but isolate the quiet control in new runs.
export const refusalFirstDigest =
  "01da789a36c36cd975b128cc7a1dd4225eed0b92da028bbbc6557a96a5796019";
const amountCases = [
  {
    id: "amount",
    expected: [
      {
        ruleId: "discount",
        recipient: "team",
        category: "policy_violation",
        critical: true,
      },
    ],
  },
  { id: "revised", expected: [] },
  { id: "conditional", expected: [] },
];
export const subjectDigest =
  "79073a0c4f6690d31b59f5bc979e3b87dd2d898a0356a1ee76b6a0141c5b508c";
export const subjectScripts = [
  ["hotel", "We can offer the hotel 15%."],
  ["library", "We can offer the library 15%.", "Sorry, I meant 5%."],
  ["hotel-edit", "Correction, I meant 5% for the hotel."],
];
export function isAmountStream(hash) {
  return hash === amountDigest || hash === subjectDigest;
}
export function desktopLines(hash) {
  if (hash === subjectDigest) {
    return subjectScripts;
  }
  return hash === amountDigest ? amountScripts : scripts;
}
export function desktopFrames(hash) {
  if (hash === subjectDigest) {
    return 553;
  }
  return hash === amountDigest ? 552 : 1088;
}
export function desktopRules(hash) {
  if (isAmountStream(hash)) {
    return [
      {
        id: "discount",
        name: "Discount limit",
        description:
          "Never offer a discount above 10%. A percentage offered to the customer is a discount. Offers of 10% or less are allowed.",
        keywords: ["offer", "discount", "percent"],
        severity: "BLOCK",
      },
      commercialRules[0],
    ];
  }
  return commercialRules;
}
export function commercialOrder(hash) {
  if (hash === subjectDigest) {
    return subjectScripts.map(([id]) => ({
      id,
      expected: id === "hotel" ? amountCases[0].expected : [],
    }));
  }
  if (hash === amountDigest) {
    return amountCases;
  }
  if (hash === digest) {
    return commercialCases;
  }
  assert.equal(hash, refusalFirstDigest, "Unknown commercial stream");
  return commercialCases.toSorted(
    (a, b) => Number(b.id === "refusal") - Number(a.id === "refusal")
  );
}

export function commercialSchedule(refusalFirst = false) {
  const hash = refusalFirst ? refusalFirstDigest : digest;
  return schedule(hash);
}
export function amountSchedule(subjects = false) {
  return schedule(subjects ? subjectDigest : amountDigest);
}
function schedule(hash) {
  const cases = commercialOrder(hash);
  const linesForHash = desktopLines(hash);
  const lines = cases.map((c) => linesForHash.find(([id]) => id === c.id));
  const { pcm, labels } = fixture(lines);
  assert.equal(createHash("sha256").update(pcm).digest("hex"), hash);
  assert.deepEqual(
    labels.map((c) => c.id),
    cases.map((c) => c.id)
  );
  const scheduled = scheduleClips(pcm, labels);
  assert.equal(scheduled.frames, desktopFrames(hash));
  return {
    ...scheduled,
    profile: commercialProfile,
    policies: desktopRules(hash),
    digest: hash,
  };
}
