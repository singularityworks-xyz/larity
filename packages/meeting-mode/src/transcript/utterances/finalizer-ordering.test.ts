import { describe, expect, jest, test } from "bun:test";
import type { SttResult } from "@larity/stt";
import { getMetricsSnapshot, resetMetrics } from "../../analysis/metrics";
import { SpeakerIdentifier } from "../speakers/identifier";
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
    { speechTimestamp: 31_100 },
    { transcript: "Next topic" },
  ]) {
    expect(continuesPending(turn, { ...partial, ...change })).toBe(false);
  }
  expect(endpointWindow("This is complete.", 3).ms).toBe(0);
  expect(endpointWindow("This is complete, but", 4).ms).toBeGreaterThan(0);
  expect(endpointWindow(turn.text, 3).ms).toBeGreaterThan(0);
});

test("a standalone repair cue waits for its corrected value across provider finals", async () => {
  const texts: string[] = [];
  const f = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    {
      adaptive: true,
      dependencies: {
        ...finalizerDependencies,
        embedder: { embed: async () => [1] },
      },
    }
  );
  f.onUtterancePublished((turn) => {
    texts.push(turn.text);
    return Promise.resolve();
  });
  const now = Date.now() - 6000;
  await f.process(makeFinal(0, "Take 18% off.", now));
  await f.process({ ...makeFinal(0, "Sorry.", now + 1000), start: 1 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await f.process({ ...makeFinal(0, "I meant 8%.", now + 2000), start: 2 });
  await f.closeSession("test-session");
  expect(texts).toEqual(["Take 18% off. Sorry. I meant 8%."]);
});

test("a repair without its value can continue only on the same voice and channel", () => {
  const turn = {
    channel: 0,
    sessionId: "test-session",
    confidenceScore: 1,
    duration: 1,
    mergedCount: 1,
    speaker: createUnidentifiedSpeaker(0),
    startOffset: 0,
    text: "Ship on Thursday. Sorry, I meant.",
    timestamp: 10,
    utteranceId: "a",
    wordCount: 6,
  };
  const partial = {
    ...makeFinal(0, "Friday", 1100),
    isFinal: false,
    start: 1.1,
  };
  expect(continuesPending(turn, partial)).toBe(true);
  expect(continuesPending(turn, { ...partial, channel: 1 })).toBe(false);
  expect(continuesPending(turn, { ...partial, diarizationIndex: 1 })).toBe(
    false
  );
  expect(continuesPending(turn, { ...partial, start: 4 })).toBe(false);
  expect(endpointWindow(turn.text, 6).ms).toBeGreaterThan(0);
  expect(endpointWindow("Correction.", 1).ms).toBeGreaterThan(0);
  expect(endpointWindow("I meant Friday.", 3).ms).toBe(0);
  expect(endpointWindow("Sorry, I meant 8%.", 4).ms).toBe(0);
  expect(endpointWindow("I'm sorry.", 2).ms).toBe(0);
});

test("an unassigned system voice cannot extend another unknown speaker's repair window", () => {
  const pending = {
    channel: 1,
    sessionId: "test-session",
    confidenceScore: 1,
    duration: 1,
    mergedCount: 1,
    speaker: createUnidentifiedSpeaker(1999),
    startOffset: 0,
    text: "Offer 25% off.",
    timestamp: 1000,
    utteranceId: "a",
    wordCount: 3,
  };
  const other = {
    ...makeFinal(1999, "Sorry, I meant", 2100),
    channel: 1,
    isFinal: false,
    start: 1.1,
  };
  expect(continuesPending(pending, other)).toBe(false);
});

for (const { first, second, channel, merge } of [
  { first: 1999, second: 1999, channel: 1, merge: false },
  { first: 1000, second: 1001, channel: 1, merge: false },
  { first: 1000, second: 1000, channel: 1, merge: true },
  { first: 999, second: 999, channel: 0, merge: true },
]) {
  test(`correction following a held amount on voices ${first} and ${second} stays in ${merge ? "one turn" : "two turns"}`, async () => {
    const texts: string[] = [];
    const f = new UtteranceFinalizer(
      { hset: async () => 0, publish: async () => 1 },
      {
        adaptive: true,
        dependencies: {
          ...finalizerDependencies,
          embedder: { embed: async () => [1] },
        },
      }
    );
    const id = new SpeakerIdentifier("test-session");
    id.registerTeamMember("owner", "Host", "host");
    f.registerSpeakerIdentifier("test-session", id);
    f.onUtterancePublished((turn) => {
      texts.push(turn.text);
      return Promise.resolve();
    });
    const now = Date.now() - 5000;
    const offer = "Offer 25% off.";
    const correction = "Sorry, I meant 5%.";
    await f.process({ ...makeFinal(first, offer, now), channel });
    await f.process({
      ...makeFinal(second, correction, now + 1100),
      channel,
      start: 1.1,
    });
    const beforeClose = [...texts];
    await f.closeSession("test-session");
    expect(beforeClose).toEqual(merge ? [] : [offer]);
    expect(texts).toEqual(
      merge ? [`${offer} ${correction}`] : [offer, correction]
    );
  });
}

import { speechSource, type TurnSource } from "./source";

test("private source offsets follow final punctuation and merges without leaking to published turns", async () => {
  const delivered: (TurnSource | undefined)[] = [];
  const messages: string[] = [];
  const finalizer = new UtteranceFinalizer(
    {
      hset: () => Promise.resolve(0),
      publish: (_, message) => {
        messages.push(message);
        return Promise.resolve(1);
      },
    },
    {
      mergerGapMs: 500,
      dependencies: {
        ...finalizerDependencies,
        embedder: { embed: () => Promise.resolve([1]) },
      },
    }
  );
  finalizer.onUtterancePublished((turn) => {
    delivered.push(turn[speechSource]);
    return Promise.resolve();
  });
  const first = makeFinal(0, "the fee,", 1000);
  const second = { ...makeFinal(0, "$41,400", 2000), start: 1 };
  await finalizer.process(first, {
    complete: false,
    parts: [{ text: first.transcript, words: [] }],
  });
  await finalizer.process(second, {
    complete: true,
    parts: [
      {
        text: "$41,400",
        words: [
          {
            raw: "private-token",
            formatted: "$41,400",
            confidence: 0.4,
            speaker: 0,
            startSample: 16_000,
            endSample: 32_000,
          },
        ],
      },
    ],
  });
  await finalizer.closeSession("test-session");
  expect(messages.join("")).not.toContain("private-token");
  expect(delivered.length).toBe(1);
  expect(delivered[0]?.fragments.length ?? 0).toBe(2);
  expect(delivered[0]).toMatchObject({
    complete: false,
    revision: 1,
    text: "The fee, $41,400.",
    fragments: [
      { offset: 0, channel: 0 },
      {
        offset: 9,
        start: 1,
        evidence: { parts: [{ words: [{ raw: "private-token" }] }] },
      },
    ],
  });
});

test("a resumed promise waits for its same-voice correction without adopting interim words", async () => {
  const texts: string[] = [];
  const f = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    {
      adaptive: true,
      dependencies: {
        ...finalizerDependencies,
        embedder: { embed: async () => [1] },
      },
    }
  );
  f.onUtterancePublished((turn) => {
    texts.push(turn.text);
    return Promise.resolve();
  });
  const now = Date.now() - 5000;
  await f.process(makeFinal(0, "We promise free support.", now), {
    complete: false,
    parts: [],
    resumedPromise: true,
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(texts).toEqual([]);
  await f.process({
    ...makeFinal(0, "Actually we cannot offer extra orders.", now + 1320),
    start: 1.32,
    isFinal: false,
  });
  await f.process({
    ...makeFinal(0, "Actually, we cannot promise that.", now + 1320),
    start: 1.32,
  });
  await f.closeSession("test-session");
  expect(texts).toEqual([
    "We promise free support. Actually, we cannot promise that.",
  ]);
});

test("a qualifier can keep a pending commitment open only for a contiguous voice", () => {
  const turn = {
    channel: 0,
    sessionId: "test-session",
    confidenceScore: 1,
    duration: 1,
    mergedCount: 1,
    speaker: createUnidentifiedSpeaker(0),
    startOffset: 0,
    text: "We promise delivery in three to five days.",
    timestamp: 10,
    utteranceId: "a",
    wordCount: 8,
  };
  for (const cue of [
    "Unless",
    "Except",
    "Only if",
    "Subject to",
    "Provided that",
  ]) {
    const partial = {
      ...makeFinal(0, `${cue} the order`, 1100),
      isFinal: false,
      start: 1.1,
    };
    expect(continuesPending(turn, partial)).toBe(false);
    expect(continuesPending(turn, partial, true), cue).toBe(true);
    expect(
      continuesPending(turn, { ...partial, diarizationIndex: 1 }, true)
    ).toBe(false);
    expect(continuesPending(turn, { ...partial, channel: 1 }, true)).toBe(
      false
    );
    expect(continuesPending(turn, { ...partial, start: 5 }, true)).toBe(false);
    expect(
      continuesPending({ ...turn, text: "Good morning." }, partial, true)
    ).toBe(false);
    expect(endpointWindow(`${cue}.`, 2, undefined, true).ms).toBeGreaterThan(0);
    expect(
      continuesPending(
        { ...turn, text: `${turn.text} ${cue}.` },
        { ...partial, transcript: "the order" },
        true
      )
    ).toBe(true);
  }
  expect(endpointWindow("Unless the order changes.", 4).ms).toBe(0);
  expect(endpointWindow("We agreed to.", 3).ms).toBe(0);
});

test.each([
  1.32, 4,
])("a revised qualification must still be adjacent at confirmation (%s)", async (start) => {
  const texts: string[] = [];
  const f = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    {
      adaptive: true,
      dependencies: {
        ...finalizerDependencies,
        profile: () => ({ commercialCues: true }),
        embedder: { embed: async () => [1] },
      },
    }
  );
  f.onUtterancePublished((turn) => {
    texts.push(turn.text);
    return Promise.resolve();
  });
  const now = Date.now() - 6000;
  const prefix = "We promise delivery in three to five days.";
  const tail = "Unless customs delays the shipment.";
  await f.process(makeFinal(0, prefix, now), {
    complete: false,
    parts: [],
    resumedPromise: true,
  });
  await f.process({
    ...makeFinal(0, "Unless payment", now + 1320),
    start: 1.32,
    isFinal: false,
  });
  await new Promise((resolve) => setTimeout(resolve, 1400));
  expect(texts).toEqual([]);
  await f.process({ ...makeFinal(0, tail, now + start * 1000), start });
  await f.closeSession("test-session");
  expect(texts).toEqual(
    start === 4 ? [prefix, tail] : [[prefix, tail].join(" ")]
  );
});

test("a confirmed amount can reuse observed silence only while uninterrupted and enabled", async () => {
  const outputs: string[] = [];
  const f = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    {
      adaptive: true,
      dependencies: {
        ...finalizerDependencies,
        profile: (session) => ({ commercialCues: session !== "control" }),
        embedder: { embed: async () => [1] },
      },
    }
  );
  f.onUtterancePublished((turn) => {
    outputs.push(turn.sessionId);
    return Promise.resolve();
  });
  const sessions = [
    "quiet",
    "restart",
    "stalled",
    "control",
    "resumed",
    "fragment",
  ];
  jest.useFakeTimers();
  try {
    for (const sessionId of sessions) {
      const silence = { ms: 1250 };
      const text =
        sessionId === "fragment"
          ? "We will charge $90 per"
          : "We will charge $90.";
      await f.process(
        { ...makeFinal(0, text, Date.now() - 8000), sessionId },
        {
          complete: false,
          parts: [],
          silence,
          ...(sessionId === "resumed" ? { resumedPromise: true as const } : {}),
        }
      );
      if (sessionId !== "stalled") {
        silence.ms = sessionId === "restart" ? 0 : 1400;
      }
    }
    // 1,350 ms minus 1,250 ms of verified audio, plus one frame.
    const advance = async (ms: number) => {
      jest.advanceTimersByTime(ms);
      // An empty final drains each session queue without modifying speech.
      await Promise.all(
        sessions.map((sessionId) =>
          f.process({ ...makeFinal(0, "", Date.now()), sessionId })
        )
      );
    };
    await advance(131);
    expect(outputs).toEqual([]);
    await advance(1);
    expect(outputs).toEqual(["quiet"]);
    // A failed early check must not restart the full correction window.
    await advance(1217);
    expect(outputs).toEqual(["quiet"]);
    await advance(1);
    expect(outputs.toSorted()).toEqual(sessions.toSorted());
    for (const id of sessions) {
      await f.closeSession(id);
    }
  } finally {
    jest.useRealTimers();
  }
});

// Commercial desktop trace, PCM 28b79df4. The range final arrived at
// 26,449 ms and the next offer at 27,780 ms, 19 ms before the timer.
const range = "We promise delivery in three to five days.";
const support = "We promise free support.";
const hotel = "We can offer the hotel 15%.";
const library = "We can offer the library 15%.";

async function replayBoundary(
  first: string,
  second: string,
  delay: number | "final-first",
  interim?: string
) {
  jest.useFakeTimers();
  const emitted: string[] = [];
  const f = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    {
      adaptive: true,
      dependencies: {
        ...finalizerDependencies,
        profile: () => ({ commercialCues: true }),
        embedder: { embed: async () => [1] },
      },
    }
  );
  f.onUtterancePublished((turn) => {
    emitted.push(turn.text);
    return Promise.resolve();
  });
  const base = Date.now() - 26_449;
  const next = {
    ...makeFinal(0, second, base + 23_150),
    start: 23.15,
    duration: 3.44,
  };
  const resumed = { complete: false, parts: [], resumedPromise: true } as const;
  try {
    await f.process(
      { ...makeFinal(0, first, base + 18_580), start: 18.58, duration: 4.57 },
      first === range ? resumed : undefined
    );
    if (delay === "final-first") {
      jest.advanceTimersByTime(1349);
      const queued = f.process(next, resumed);
      jest.advanceTimersByTime(1);
      await queued;
    } else {
      if (interim) {
        const partial = { ...next, transcript: interim, isFinal: false };
        await f.process(partial);
        jest.advanceTimersByTime(1000);
        await f.process(partial);
      }
      jest.advanceTimersByTime(interim ? delay - 1000 : delay);
      await f.process(next, second === support ? resumed : undefined);
    }
    const atSecondFinal = [...emitted];
    if (second === support || second === library) {
      // Reconstruct the repair interim. The trace only retained final arrivals.
      jest.advanceTimersByTime(820);
      await f.process({
        ...makeFinal(0, "Actually", base + 26_590),
        start: 26.59,
        isFinal: false,
      });
      jest.advanceTimersByTime(1966);
      await f.process({
        ...makeFinal(
          0,
          second === support
            ? "Actually, we cannot promise that."
            : "Sorry, I meant 5%.",
          base + 26_590
        ),
        start: 26.59,
      });
    }
    await f.closeSession("test-session");
    return { atSecondFinal, emitted };
  } finally {
    jest.useRealTimers();
  }
}

test.each([
  1331, 1349, 1350, 1351,
])("independent offer releases the range at or before its final (%d ms)", async (delay) => {
  expect(await replayBoundary(range, support, delay)).toEqual({
    atSecondFinal: [range],
    emitted: [range, `${support} Actually, we cannot promise that.`],
  });
});

test("a queued final wins the race against a stale expiry callback", async () => {
  expect(await replayBoundary(range, support, "final-first")).toEqual({
    atSecondFinal: [range],
    emitted: [range, `${support} Actually, we cannot promise that.`],
  });
});

test("repeated interims cannot postpone the original maximum wait", async () => {
  const tail = "Unless the order changes.";
  expect((await replayBoundary(range, tail, 7999, "Unless")).emitted).toEqual([
    `${range} ${tail}`,
  ]);
  expect((await replayBoundary(range, tail, 8000, "Unless")).emitted).toEqual([
    range,
    tail,
  ]);
});

test("a revised partial cannot bind a new promise to the previous range", async () => {
  expect(
    (await replayBoundary(range, support, 1600, "Unless payment")).atSecondFinal
  ).toEqual([range]);
});

test("the next project owns its immediate amount repair", async () => {
  expect((await replayBoundary(hotel, library, 300)).emitted).toEqual([
    hotel,
    `${library} Sorry, I meant 5%.`,
  ]);
});

test.each([
  "Unless the order changes.",
  "Provided that customs clears it.",
  "As long as the parts arrive.",
])("keeps a genuine range exception %s", async (tail) => {
  expect((await replayBoundary(range, tail, 1331)).emitted).toEqual([
    `${range} ${tail}`,
  ]);
});

async function collectLateQualification(
  prefix: string,
  next: Partial<SttResult>,
  elapsedMs: number,
  intervening = false
) {
  jest.useFakeTimers();
  const written: string[] = [];
  const emitted: [string, number, string, string | undefined][] = [];
  const finalizer = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    {
      persist: (turn) => {
        written.push(`${turn.utteranceId}:${turn.revision}`);
        return Promise.resolve();
      },
      dependencies: {
        ...finalizerDependencies,
        profile: () => ({ commercialCues: true }),
        embedder: { embed: async () => [1] },
      },
    }
  );
  const id = new SpeakerIdentifier("test-session");
  id.registerTeamMember("owner", "Host", "host");
  finalizer.registerSpeakerIdentifier("test-session", id);
  const firstPublication = Promise.withResolvers<void>();
  finalizer.onUtterancePublished((turn, options) => {
    emitted.push([
      turn.utteranceId,
      turn.revision ?? 0,
      turn.text,
      options?.republish,
    ]);
    firstPublication.resolve();
    return Promise.resolve();
  });
  try {
    const at = Date.now();
    await finalizer.process(makeFinal(0, prefix, at));
    if (elapsedMs) {
      jest.advanceTimersByTime(elapsedMs);
      await firstPublication.promise;
    }
    if (intervening) {
      await finalizer.process({
        ...makeFinal(1001, "I have another question.", at + 1050),
        channel: 1,
        start: 1.05,
      });
    }
    const before = emitted.slice();
    await finalizer.process({
      ...makeFinal(0, "Unless the order changes.", at + 1230),
      start: 1.23,
      ...next,
    });
    await finalizer.closeSession("test-session");
    return {
      written,
      before,
      emitted,
    };
  } finally {
    jest.useRealTimers();
  }
}

test("a late qualification persists a revision of the same utterance without delaying its first publication", async () => {
  const prefix = "We guarantee Friday delivery.";
  const late = await collectLateQualification(prefix, {}, 2000);
  expect(late.before).toEqual([["test-session:0", 1, prefix, undefined]]);
  expect(late.written).toEqual(["test-session:0:1", "test-session:0:2"]);
  expect(late.emitted).toEqual([
    ["test-session:0", 1, prefix, undefined],
    [
      "test-session:0",
      2,
      `${prefix} Unless the order changes.`,
      "qualification",
    ],
  ]);
  const open = await collectLateQualification(prefix, {}, 0);
  expect(open.written).toEqual(["test-session:0:1"]);
  expect(open.emitted).toEqual([
    ["test-session:0", 1, `${prefix} Unless the order changes.`, undefined],
  ]);
});

test("a late qualification does not revise ambiguous, interrupted or nonadjacent speech", async () => {
  const prefix = "We guarantee Friday delivery.";
  for (const [prior, next, intervening] of [
    [prefix, { start: 6 }, false],
    [prefix, { channel: 1, diarizationIndex: 1001 }, false],
    [
      prefix,
      { transcript: "Unless the order changes, we will need a new quote." },
      false,
    ],
    [prefix, {}, true],
    ["We guarantee Friday delivery and we promise a refund.", {}, false],
  ] as const) {
    const { emitted } = await collectLateQualification(
      prior,
      next,
      2000,
      intervening
    );
    expect(emitted.length).toBeGreaterThan(1);
    expect(emitted.every((entry) => entry[1] === 1)).toBe(true);
  }
});
