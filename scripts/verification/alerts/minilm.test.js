import { expect, test } from "bun:test";
import { startMiniLM, validateEmbedding } from "./minilm.js";
import { atThreshold } from "./minilm-calibration";
import { partition, rankWindow, trailingText } from "./minilm-retrieval.js";

const valid = {
  vector: [1, ...new Array(383).fill(0)],
  cpuMs: 4.1,
  rssKiB: 98_200,
  truncated: false,
};

test("local replay accepts only normalized finite MiniLM vectors and valid metrics", () => {
  expect(() => validateEmbedding(valid)).not.toThrow();
  for (const patch of [
    { vector: [] },
    { vector: new Array(384).fill(0) },
    { vector: new Array(768).fill(1 / Math.sqrt(768)) },
    { vector: [Number.NaN, ...valid.vector.slice(1)] },
    { vector: [2, ...valid.vector.slice(1)] },
    { truncated: 0 },
    { rssKiB: 0 },
    { cpuMs: -1 },
    { cpuMs: Number.POSITIVE_INFINITY },
  ]) {
    expect(() => validateEmbedding({ ...valid, ...patch })).toThrow();
  }
});

test("the local inference subprocess cannot start outside verification", async () => {
  const previous = process.env.LARITY_RELEASE;
  try {
    process.env.LARITY_RELEASE = "not-a-fixture";
    await expect(startMiniLM("/unused")).rejects.toThrow("fixture");
  } finally {
    if (previous === undefined) {
      delete process.env.LARITY_RELEASE;
    } else {
      process.env.LARITY_RELEASE = previous;
    }
  }
});

test("window ranking uses time, excludes the right edge and handles a missing window", () => {
  const turns = [
    { midpoint: 2000, vector: [1, 0] },
    { midpoint: 1000, vector: [0, 1] },
  ];
  expect(rankWindow(turns, [1, 0], { start: 1, end: 2 }).rank).toBe(2);
  expect(rankWindow(turns, [1, 0], { start: 3, end: 4 }).rank).toBeNull();
});

test("topic sensitivity compares the current centroid rather than the last turn", () => {
  expect(
    partition(
      [
        [1, 0],
        [0.8, 0.6],
        [0.28, 0.96],
      ],
      0.75
    )
  ).toMatchObject({
    groups: 2,
    singletons: 1,
    largest: 2,
  });
});

test("contextual retrieval includes at most two earlier turns and no future words", () => {
  const turns = ["first", "second", "third", "fourth", "fifth"].map((text) => ({
    text,
  }));
  expect(trailingText(turns, 0)).toBe("first");
  expect(trailingText(turns, 1)).toBe("first second");
  expect(trailingText(turns, 3)).toBe("second third fourth");
});

test("calibration applies the raw cosine floor before lexical ranking", () => {
  const scores = atThreshold(
    [
      [
        { correct: true, score: 0.4, rank: 0.52 },
        { correct: false, score: 0.45, rank: 0.45 },
      ],
    ],
    0.45
  );
  expect(scores).toMatchObject({
    tp: 0,
    fp: 1,
    fn: 1,
    rerankedTop1: 0,
    rerankedTop3: 0,
  });
});

test("adaptive partition only relaxes the threshold for the last topic within 30 seconds", () => {
  const vectors = [
    [1, 0],
    [0.4, Math.sqrt(0.84)],
  ];
  expect(partition(vectors, "adaptive", [0, 30_000]).groups).toBe(1);
  expect(partition(vectors, "adaptive", [0, 30_001]).groups).toBe(2);
});

test("sentence retrieval preserves the turn midpoint and gives each turn one rank", () => {
  const turns = [
    {
      midpoint: 2000,
      vector: [0, 1],
      children: [
        [1, 0],
        [1, 0],
      ],
    },
    { midpoint: 1000, vector: [0.8, 0.6] },
  ];
  expect(rankWindow(turns, [1, 0], { start: 1, end: 2 }).rank).toBe(2);
});
