import { describe, expect, test } from "bun:test";
import type { SttResult } from "@larity/stt";
import { getMetricsSnapshot, resetMetrics } from "../../analysis/metrics";
import { continuesPending, endpointWindow } from "./endpoint";
import { UtteranceFinalizer } from "./finalizer";
import { createUnidentifiedSpeaker } from "./types";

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
    "We will deliver on Friday. We will not deliver on Friday.",
  ]);
  await finalizer.closeSession(final.sessionId);
});

test("a same-speaker repair remains one literal turn with a fresh embedding", async () => {
  const texts: string[] = [];
  const f = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    {
      adaptive: true,
      dependencies: {
        ...finalizerDependencies,
        embedder: { embed: async (text: string) => [text.length] },
      },
    }
  );
  let length: number | undefined;
  f.onUtterancePublished(async (u) => {
    texts.push(u.text);
    length = (await u.embeddingPromise)?.[0] ?? u.embedding?.[0];
  });
  const now = Date.now() - 2000;
  await f.process(makeFinal(0, "Give them 25% off.", now));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(texts).toEqual([]);
  await f.process({
    ...makeFinal(0, "Sorry, I meant 5%.", now + 1200),
    start: 1.2,
  });
  await f.closeSession("test-session");
  expect(length).toBe(texts[0]?.length);
  expect(texts).toEqual(["Give them 25% off. Sorry, I meant 5%."]);
});

test("only a contiguous same-channel speaker can extend a price correction", () => {
  const turn = {
    channel: 0,
    sessionId: "test-session",
    confidenceScore: 1,
    duration: 1,
    mergedCount: 1,
    speaker: createUnidentifiedSpeaker(0),
    startOffset: 0,
    text: "Apply 17% off.",
    timestamp: 10,
    utteranceId: "a",
    wordCount: 3,
  };
  const partial = {
    ...makeFinal(0, "Sorry I meant", 1100),
    isFinal: false,
    start: 1.1,
  };
  expect(continuesPending(turn, partial)).toBe(true);
  for (const change of [
    { diarizationIndex: 1 },
    { channel: 1 },
    { start: 5 },
    { transcript: "Next topic" },
  ]) {
    expect(continuesPending(turn, { ...partial, ...change })).toBe(false);
  }
  expect(endpointWindow("This is complete.", 3)).toBe(0);
  expect(endpointWindow("This is complete, but", 4)).toBeGreaterThan(0);
  expect(endpointWindow(turn.text, 3)).toBeGreaterThan(0);
});

test("allow a late repair cue on a new diarization index for the same verified identity", () => {
  const speaker = {
    ...createUnidentifiedSpeaker(0),
    userId: "ada",
    confidence: 1,
  };
  const turn = {
    speaker,
    sessionId: "s",
    utteranceId: "s:1",
    wordCount: 3,
    mergedCount: 1,
    text: "Apply 19% off.",
    timestamp: 10,
    startOffset: 0,
    duration: 1,
    channel: 0,
    confidenceScore: 1,
  };
  const partial = {
    ...makeFinal(1, "Sorry, I meant", 1010),
    sessionId: "s",
    start: 1.1,
    isFinal: false,
  };
  expect(endpointWindow(turn.text, 3, true)).toBeGreaterThan(1409);
  expect(
    continuesPending(turn, partial, { ...speaker, diarizationIndices: [1] })
  ).toBe(true);
  expect(continuesPending(turn, partial, { ...speaker, userId: "bob" })).toBe(
    false
  );
});
