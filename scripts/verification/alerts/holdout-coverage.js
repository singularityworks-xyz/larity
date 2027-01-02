import { alertPriority } from "@larity/contracts/alerts";
import { issueKey } from "./score";

const conversations = [
  "sales",
  "negotiation",
  "support",
  "delivery",
  "internal",
];
const conditions = ["overlap", "noise", "sustained"];
const opaque = /^[A-Za-z0-9_-]+$/u;

function verifiedSpeech({ coverage }) {
  return (
    coverage?.language === "en" &&
    coverage.human === true &&
    coverage.rolesVerified === true &&
    conversations.includes(coverage.conversation) &&
    ["mixed", "native_separate"].includes(coverage.tracks) &&
    Array.isArray(coverage.conditions) &&
    coverage.conditions.every((c) => conditions.includes(c)) &&
    Array.isArray(coverage.accentGroups) &&
    coverage.accentGroups.length > 0 &&
    coverage.accentGroups.every(
      (group) => typeof group === "string" && opaque.test(group)
    )
  );
}

// Freeze reviewer observations with the labels. A second recipient, a duplicate
// render or a provider prediction cannot introduce a new covered issue.
function roomLabels(room) {
  let refusals = 0;
  const issues = new Map();
  const edits = new Set();
  for (const sample of room.samples) {
    for (const label of sample.expected) {
      issues.set(issueKey(label), label);
    }
    for (const edit of sample.expectedWithdrawals ?? []) {
      edits.add(edit.id);
    }
    if (
      sample.control === "refusal" &&
      !sample.expected.length &&
      !sample.expectedWithdrawals?.length
    ) {
      refusals++;
    }
  }
  return { issues, edits, refusals };
}
function counts(rooms) {
  const verified = rooms.filter(verifiedSpeech);
  const speech = verified.map((r) => r.coverage);
  const byCategory = Object.fromEntries(
    Object.keys(alertPriority).map((key) => [key, 0])
  );
  let quietMeetings = 0,
    quietMs = 0,
    refusals = 0,
    corrections = 0,
    customRules = 0;
  for (const room of verified) {
    const labels = roomLabels(room);
    const { issues, edits } = labels;
    refusals += labels.refusals;
    for (const label of issues.values()) {
      byCategory[label.category]++;
      if (typeof label.ruleId === "string" && label.ruleId.trim()) {
        customRules++;
      }
    }
    corrections += edits.size;
    if (!(issues.size || edits.size)) {
      quietMeetings++;
      quietMs += room.durationMs;
    }
  }
  return {
    meetings: rooms.length,
    unverified: rooms.length - verified.length,
    byCategory,
    quietMeetings,
    quietMs,
    refusals,
    corrections,
    customRules,
    accentGroups: new Set(speech.flatMap((s) => s.accentGroups)).size,
    separateTracks: speech.filter((s) => s.tracks === "native_separate").length,
    conversations: Object.fromEntries(
      conversations.map((key) => [
        key,
        speech.filter((s) => s.conversation === key).length,
      ])
    ),
    conditions: Object.fromEntries(
      conditions.map((key) => [
        key,
        speech.filter((s) => s.conditions.includes(key)).length,
      ])
    ),
  };
}

export function holdoutCoverage(meetings) {
  const evaluated = meetings.filter((m) => m.partition !== "development");
  const representative = counts(
    evaluated.filter((m) => m.partition === "representative")
  );
  const challenge = counts(
    evaluated.filter((m) => m.partition === "challenge")
  );
  const all = counts(evaluated);
  const missing = [];
  if (all.unverified) {
    missing.push("verified English conversations");
  }
  if (!representative.quietMeetings) {
    missing.push("representative quiet meeting");
  }
  if (all.accentGroups < 2) {
    missing.push("accent variation");
  }
  for (const key of [
    "refusals",
    "corrections",
    "customRules",
    "separateTracks",
  ]) {
    if (!all[key]) {
      missing.push(key);
    }
  }
  for (const key of ["conditions", "conversations", "byCategory"]) {
    for (const [name, n] of Object.entries(all[key])) {
      if (!n) {
        missing.push(`${key}.${name}`);
      }
    }
  }
  return { representative, challenge, missing };
}
