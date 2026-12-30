import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { digest, fixture } from "./commercial-replay.js";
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
export function commercialSchedule() {
  const { pcm, labels } = fixture();
  assert.equal(createHash("sha256").update(pcm).digest("hex"), digest);
  assert.deepEqual(
    labels.map((c) => c.id),
    commercialCases.map((c) => c.id)
  );
  return {
    ...scheduleClips(pcm, labels),
    profile: commercialProfile,
    policies: commercialRules,
    digest,
  };
}
