import { expect, test } from "bun:test";
import { Tier3SearchEngine } from "../analysis/tiers/tier3/tier3";
import type { Utterance } from "../transcript/utterances/types";
import { TopicManager } from "./manager";

const publisher = {
  hset: async () => 1,
  publish: async () => 1,
};
function turn(
  similarity: number,
  text = "Update the project timeline"
): Utterance {
  return {
    sessionId: "s",
    utteranceId: "t",
    timestamp: 1000,
    text,
    embedding: [
      similarity,
      Math.sqrt(1 - similarity ** 2),
      ...new Array(382).fill(0),
    ],
  } as Utterance;
}

test("MiniLM joins a related follow-up while the Gemini default stays unchanged", async () => {
  for (const minilm of [true, false]) {
    const manager = new TopicManager(publisher, {
      enableAsyncSummarization: false,
      minilm,
    });
    const first = await manager.assignTopic(turn(1));
    const second = await manager.assignTopic(turn(0.39));
    expect(second === first).toBe(minilm);
    expect(await manager.assignTopic(turn(-1))).not.toBe(first);
  }
});

test("local ledger retrieves relevant commitments without promoting weak matches", async () => {
  const ledger = {
    search: (_id: string, _v: number[], opts?: { minSimilarity?: number }) =>
      [
        {
          commitment: { id: "other", statement: "Send the final proposal" },
          similarity: 0.51,
        },
        {
          commitment: { id: "right", statement: "Update project timelines" },
          similarity: 0.49,
        },
        {
          commitment: { id: "weak", statement: "Update the project timeline" },
          similarity: 0.26,
        },
      ].filter((row) => row.similarity >= (opts?.minSimilarity ?? 0)),
  };
  const engine = new Tier3SearchEngine({ minilm: true });
  const result = await engine.evaluate(turn(1), null, ledger, []);
  expect(result.ledgerMatches.map((m) => m.id)).toEqual(["right", "other"]);
  expect(result.ledgerMatches[0]?.score).toBe(0.49);
  expect(
    (await new Tier3SearchEngine().evaluate(turn(1), null, ledger, []))
      .ledgerMatches
  ).toEqual([]);
});

test("an old topic needs stronger evidence after a gap", async () => {
  const manager = new TopicManager(publisher, {
    minilm: true,
    enableAsyncSummarization: false,
  });
  const first = await manager.assignTopic(turn(1));
  expect(
    await manager.assignTopic({ ...turn(0.39), timestamp: 40_000 })
  ).not.toBe(first);
  expect(await manager.assignTopic({ ...turn(1), timestamp: 41_000 })).toBe(
    first
  );
});
