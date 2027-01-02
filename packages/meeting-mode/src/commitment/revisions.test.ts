import { expect, test } from "bun:test";
import type { Redis } from "ioredis";
import { ConstraintManager } from "../constraint/manager";
import { CommitmentLedger } from "./ledger";

const statement =
  "We guarantee delivery by June 2. Give the hotel an 18% discount.";
const speaker = {
  speakerId: "A",
  userId: "ada",
  name: "Ada",
  confidence: 1,
  type: "TEAM" as const,
  diarizationIndices: [0],
  isCurrentUser: true,
};
const revision = {
  utteranceId: "turn",
  channel: 0,
  startOffset: 1,
  duration: 4,
  original: statement,
  remaining: "We guarantee delivery by June 2.",
  replacementId: "turn2",
  replacement: "Correction, I meant 8%.",
};
function cache() {
  const values = new Map<string, string>();
  return {
    publish: async () => 1,
    get: async (key: string) => values.get(key) ?? null,
    set: async (key: string, value: string) => values.set(key, value),
  } as unknown as Redis;
}
test("a corrected promise cannot return through the vector index or a restarted ledger", async () => {
  const redis = cache();
  const open = () =>
    new CommitmentLedger(redis, "s", { snapshotDebounceMs: 0 });
  const ledger = open();
  const input = {
    statement,
    timestamp: 1,
    topicId: "t",
    type: "price" as const,
    utteranceId: "turn",
    speaker,
    embedding: [1, 0],
    extractedData: { amount: 18 },
  };
  const original = await ledger.insert(input);
  await ledger.insert({
    ...input,
    utteranceId: "other",
    statement: "Other project.",
  });
  expect(ledger.search([1, 0])).toHaveLength(2);
  await ledger.reviseUtterance(revision);
  await ledger.reviseUtterance(revision);
  expect(ledger.search([1, 0]).map((m) => m.commitment.utteranceId)).toEqual([
    "other",
  ]);
  expect(ledger.getById(original.id)?.extractedData).toBeUndefined();
  const after = open();
  expect((await after.hydrateFromSnapshot()).loaded).toBe(2);
  expect(after.getById(original.id)?.statement).toBe(revision.remaining);
  expect(after.getRevisions()).toEqual([revision]);
  expect(after.search([1, 0])).toHaveLength(1);
  await after.reviseUtterance({ ...revision, remaining: "" });
  expect(after.getById(original.id)?.status).toBe("superseded");
  expect(after.getAll().find((c) => c.utteranceId === "other")?.status).toBe(
    "tentative"
  );
});
test("saves a revision even when enrichment did not produce a commitment", async () => {
  const redis = cache();
  const ledger = new CommitmentLedger(redis, "s", { snapshotDebounceMs: 0 });
  await ledger.reviseUtterance(revision);
  const next = new CommitmentLedger(redis, "s");
  await next.hydrateFromSnapshot();
  expect(next.getRevisions()).toEqual([revision]);
});
test("constraint snapshots retain only surviving facts even after removing the last one", async () => {
  const redis = cache();
  const open = () => new ConstraintManager(redis, { snapshotDebounceMs: 0 });
  const manager = open();
  await manager.processUtterance({
    sessionId: "s",
    utteranceId: "turn",
    timestamp: 1,
    startOffset: 1,
    duration: 4,
    text: statement,
    speaker,
    confidenceScore: 1,
    wordCount: 12,
    mergedCount: 1,
  });
  expect(manager.getAll("s")).toHaveLength(2);
  await manager.reviseUtterance("s", revision);
  expect(manager.getAll("s").map((c) => c.value)).toEqual([revision.remaining]);
  const next = open();
  await next.ensureHydrated("s");
  expect(next.getAll("s").map((c) => c.type)).toEqual(["date"]);
  await next.reviseUtterance("s", { ...revision, remaining: "" });
  const last = open();
  await last.ensureHydrated("s");
  expect(last.getAll("s")).toEqual([]);
});
