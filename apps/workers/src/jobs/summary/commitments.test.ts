import { expect, test } from "bun:test";
import { projectLedger, type RedisCommitment } from "./commitments";

test("review revisions keep independent claims, strip stale facts and leave the manifest intact", () => {
  const raw: RedisCommitment = {
    id: "A",
    topicId: "t",
    utteranceId: "u",
    speaker: { speakerId: "s", type: "TEAM" },
    status: "confirmed",
    timestamp: 1000,
    type: "price",
    statement: "We offer 20% and ship Friday.",
    normalizedStatement: "offer 20% and ship friday",
    embedding: [0.2],
    embeddingBase64: "abcd",
    extractedData: { amount: 20 },
  };
  const unchanged = { ...raw, id: "B", utteranceId: "other" };
  const edit = {
    channel: 0,
    duration: 1,
    original: raw.statement,
    remaining: "We ship Friday.",
    replacement: "Correction, no discount.",
    replacementId: "r1",
    startOffset: 1,
    utteranceId: "u",
  };
  const projections = projectLedger([raw, unchanged], [edit]);
  expect(projections.commitments[0]?.statement).toBe("We ship Friday.");
  expect(JSON.stringify(projections.commitments[0])).not.toContain("20");
  expect(projections.commitments[0]?.embeddingBase64).toBeUndefined();
  expect(projections.commitments[0]?.embedding).toBeUndefined();
  expect(projections.commitments[1]).toEqual(unchanged);
  const later = {
    ...edit,
    remaining: "",
    replacementId: "r2",
    replacement: "We cannot promise a date either.",
  };
  expect(projectLedger([raw, unchanged], [edit, later])).toEqual({
    commitments: [unchanged],
    revisions: [later],
  });
  expect(raw.embedding).toEqual([0.2]);
  expect(raw.statement).toContain("20%");
});
