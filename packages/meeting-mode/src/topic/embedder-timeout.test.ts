import { expect, mock, test } from "bun:test";
import { getMetricsSnapshot, resetMetrics } from "../analysis/metrics";
import { EmbeddingQuota, GoogleGenAIEmbedder } from "./embedder";

function rateLimit(delay: string) {
  return Object.assign(
    new Error(
      JSON.stringify({
        error: {
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.RetryInfo",
              retryDelay: delay,
            },
          ],
        },
      })
    ),
    { status: 429 }
  );
}

test("a hung vector request is aborted without provider access in tests", async () => {
  let aborted = false;
  const embedder = new GoogleGenAIEmbedder(
    (_text, signal) =>
      new Promise(() =>
        signal.addEventListener("abort", () => {
          aborted = true;
        })
      ),
    new EmbeddingQuota()
  );
  await expect(embedder.embed("private speech", 1)).rejects.toThrow(
    "timed out"
  );
  expect(aborted).toBe(true);
});

test("one provider quota rejection cools down both topic and live callers until the requested time", async () => {
  resetMetrics();
  let at = 100;
  const quota = new EmbeddingQuota(() => at);
  const request = mock(async () => [1, 0]).mockRejectedValueOnce(
    rateLimit("75609s")
  );
  const first = new GoogleGenAIEmbedder(request, quota);
  const other = new GoogleGenAIEmbedder(request, quota);
  await expect(first.embed("private speech")).rejects.toThrow("rate limited");
  at += 75_608_999;
  await expect(other.embed("other speaker")).rejects.toThrow("paused");
  expect(request).toHaveBeenCalledTimes(1);
  at++;
  expect(await other.embed("after reset")).toEqual([1, 0]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(getMetricsSnapshot().counters).toMatchObject({
    "pipeline.embedding_requests_total": 2,
    "pipeline.embedding_rate_limits_total": 1,
    "pipeline.embedding_cooldown_total": 1,
  });
});
test("a malformed retry time has a finite fallback and other failures do not pause the project", async () => {
  let at = 0;
  const quota = new EmbeddingQuota(() => at);
  const request = mock(async () => [1, 0])
    .mockRejectedValueOnce(rateLimit("never"))
    .mockRejectedValueOnce(
      Object.assign(new Error("private raw request body"), { status: 503 })
    );
  const embedder = new GoogleGenAIEmbedder(request, quota);
  await expect(embedder.embed("x")).rejects.toThrow("rate limited");
  at = 59_999;
  await expect(embedder.embed("x")).rejects.toThrow("paused");
  at++;
  await expect(embedder.embed("x")).rejects.toThrow("Embedding unavailable");
  expect(await embedder.embed("x")).toEqual([1, 0]);
  expect(request).toHaveBeenCalledTimes(3);
});
