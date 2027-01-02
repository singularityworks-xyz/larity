import { expect, mock, test } from "bun:test";
import { usableEmbedding } from "./embeddings";
import { embeddingCache } from "./persist-transcript";

test("summary stops requesting optional embeddings after a provider failure", async () => {
  const vector = Array.from({ length: 768 }, () => 0.1);
  const generate = mock((text: string) =>
    text === "available"
      ? Promise.resolve(vector)
      : Promise.reject(new Error("Embedding quota exceeded"))
  );
  const unavailable = mock(() => undefined);
  const embed = embeddingCache(unavailable, generate);

  expect(await embed("available")).toEqual(vector);
  expect(await embed("rate limited")).toBeNull();
  expect(await embed("persisted without a vector")).toBeNull();
  expect(await embed("available")).toEqual(vector);
  expect(unavailable).toHaveBeenCalledTimes(1);
  expect(generate).toHaveBeenCalledTimes(2);
});

test("summary accepts only embeddings compatible with the persisted vector columns", () => {
  expect(usableEmbedding(Array.from({ length: 384 }, () => 0.1))).toBe(false);
  expect(usableEmbedding(Array.from({ length: 768 }, () => 0.1))).toBe(true);
  expect(usableEmbedding(Array.from({ length: 768 }, () => Number.NaN))).toBe(
    false
  );
});
