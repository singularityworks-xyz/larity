import { describe, expect, test } from "bun:test";
import type { SttResult } from "@larity/stt";
import { getMetricsSnapshot, resetMetrics } from "../../analysis/metrics";
import { UtteranceFinalizer } from "./finalizer";

const resolvers: Array<(embedding: number[]) => void> = [];
const finalizerDependencies = {
  embedder: {
    embed() {
      return new Promise<number[]>((resolve) => {
        resolvers.push(resolve);
      });
    },
  },
  topicManager: {
    applyTier2TopicDelta: () => Promise.resolve(),
    assignTopic: (utterance: { embeddingPromise?: Promise<unknown> }) =>
      (utterance.embeddingPromise ?? Promise.resolve()).then(() => "topic-1"),
    closeSession: () => Promise.resolve(),
    getTopics: () => [],
  },
};

function makeFinal(
  diarizationIndex: number,
  text: string,
  speechTimestamp: number
): SttResult {
  return {
    channel: 0,
    confidence: 0.9,
    diarizationIndex,
    duration: 1,
    isFinal: true,
    sessionId: "test-session",
    speechTimestamp,
    start: 0,
    transcript: text,
    ts: Date.now(),
    type: "stt_final",
  };
}

describe("UtteranceFinalizer per-session ordering", () => {
  test("two rapid finals publish in finalize order despite slow first embed", async () => {
    resetMetrics();
    resolvers.length = 0;
    const publishedIds: string[] = [];
    const finalizer = new UtteranceFinalizer(
      {
        hset: () => Promise.resolve(0),
        publish: (channel, message) => {
          if (!channel.startsWith("meeting.utterance.")) {
            return Promise.resolve(1);
          }
          const parsed = JSON.parse(message) as { utteranceId?: string };
          if (parsed.utteranceId) {
            publishedIds.push(parsed.utteranceId);
          }
          return Promise.resolve(1);
        },
      },
      { dependencies: finalizerDependencies }
    );

    const now = Date.now();
    const first = finalizer.process(
      makeFinal(0, "first speaker says hello", now - 2000)
    );
    const second = finalizer.process(
      makeFinal(1, "second speaker replies here", now - 1000)
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(resolvers.length).toBe(2);
    expect(publishedIds[0]).toBe("test-session:0");

    resolvers[0]?.([0.1]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(resolvers.length).toBe(2);
    resolvers[1]?.([0.2]);

    await Promise.all([first, second]);
    expect(publishedIds[0]).toBe("test-session:0");

    await finalizer.closeSession("test-session");
    expect(publishedIds).toEqual(["test-session:0", "test-session:1"]);
    expect(
      getMetricsSnapshot().histograms["finalizer.stt_final_to_publish_ms"]
        ?.count
    ).toBe(2);
  });
});

test("prefetches once and uses only the exact finalized text", async () => {
  const texts: string[] = [];
  const finalizer = new UtteranceFinalizer(
    { hset: () => Promise.resolve(0), publish: () => Promise.resolve(1) },
    {
      prefetchEmbedding: true,
      dependencies: {
        ...finalizerDependencies,
        embedder: {
          embed(text: string) {
            texts.push(text);
            return Promise.resolve([1]);
          },
        },
      },
    }
  );
  const final = makeFinal(0, "We will deliver on Friday.", Date.now());
  const partial = { ...final, isFinal: false, type: "stt_partial" as const };
  await finalizer.process(partial);
  await finalizer.process(partial);
  expect(texts).toEqual([final.transcript]);
  await finalizer.process(final);
  expect(texts).toHaveLength(1);
  await finalizer.process(partial);
  await finalizer.process({
    ...final,
    transcript: "We will not deliver on Friday.",
  });
  expect(texts).toEqual([
    final.transcript,
    final.transcript,
    "We will not deliver on Friday.",
  ]);
  await finalizer.closeSession(final.sessionId);
});
