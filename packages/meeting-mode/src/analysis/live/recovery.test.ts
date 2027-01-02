import { expect, test } from "bun:test";
import { UtteranceMerger } from "../../transcript/utterances/merger";
import { sourceFor, speechSource } from "../../transcript/utterances/source";
import type { Utterance } from "../../transcript/utterances/types";
import { buildRecoveryBatch, LiveRecovery } from "./recovery";

function turn(index: number, text = "I promise Friday delivery."): Utterance {
  return {
    sessionId: "s",
    utteranceId: `t${index}`,
    revision: 1,
    timestamp: 1000 * index,
    duration: 1,
    channel: 0,
    startOffset: index,
    text,
    confidenceScore: 1,
    mergedCount: 1,
    wordCount: 5,
    speaker: {
      speakerId: "p",
      userId: "a",
      name: "Ana",
      diarizationIndices: [0],
      isCurrentUser: true,
      type: "TEAM",
      confidence: 1,
    },
  };
}
function item(i: number, text?: string) {
  return { utterance: turn(i, text), attempt: 1 };
}

test("combines only adjacent verified turns and maps every claim back to its source", () => {
  const a = item(1, "The price is $15. And we will ship Friday.");
  const b = item(2, "We offer an 18% discount");
  const c = item(3, "Actually, I meant an 8% discount.");
  const result = buildRecoveryBatch([a, b, c]);
  expect(result.turns).toEqual([a, b]);
  expect(result.utterance.text).toContain(b.utterance.text);
  expect(
    result.claims.map((x) => [
      x.utterance.utteranceId,
      x.utterance.timestamp,
      x.index,
    ])
  ).toEqual([
    ["t1", 1000, 0],
    ["t1", 1000, 1],
    ["t2", 2000, 0],
  ]);
  for (const other of [
    { channel: 1 },
    { sessionId: "z" },
    { speaker: { ...b.utterance.speaker, userId: "b" } },
    { timestamp: 15_000 },
    { speaker: { ...b.utterance.speaker, confidence: 0 } },
    { topicId: "new" },
  ]) {
    expect(
      buildRecoveryBatch([a, { ...b, utterance: { ...b.utterance, ...other } }])
        .turns
    ).toHaveLength(1);
  }
  expect(buildRecoveryBatch([c, item(4)]).turns).toHaveLength(1);
});

test("bounded retries yield to pending corrections, isolate sessions and finish idle accounting", async () => {
  const called: string[][] = [];
  const exhausted: string[] = [];
  const lane = new LiveRecovery({
    sessionId: "s",
    delayMs: 1,
    process: (group) => {
      called.push(group.turns.map((t) => t.utterance.utteranceId));
      return Promise.resolve(
        group.turns.filter((t) => t.utterance.utteranceId === "t1")
      );
    },
    exhaust: (failed) => {
      exhausted.push(failed.utterance.utteranceId);
      return Promise.resolve();
    },
  });
  const release = lane.holdCorrection();
  lane.defer(item(1));
  lane.defer(item(1));
  lane.defer(item(2));
  lane.defer(item(3, "Correction, delivery is Monday."));
  expect(() =>
    lane.defer({ ...item(4), utterance: { ...turn(4), sessionId: "other" } })
  ).toThrow();
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(called).toEqual([]);
  release();
  await lane.idle();
  expect(called).toEqual([["t3"], ["t1", "t2"], ["t1"]]);
  expect(exhausted).toEqual(["t1"]);
  lane.close();
});

test("cancelled recovery cannot start a second task or keep a closed session alive", async () => {
  const started = Promise.withResolvers<void>();
  const hold = Promise.withResolvers<void>();
  let calls = 0;
  const lane = new LiveRecovery({
    sessionId: "s",
    delayMs: 0,
    process: async (group) => {
      calls++;
      started.resolve();
      await hold.promise;
      return group.turns;
    },
    exhaust: () => Promise.reject(new Error("closed")),
  });
  lane.defer(item(1));
  lane.defer(item(50));
  await started.promise;
  const done = lane.idle();
  lane.close();
  hold.resolve();
  await done;
  expect(calls).toBe(1);
});

test("paged overflow recovers every id once without retaining embeddings", async () => {
  const queue = Array.from({ length: 152 }, (_, i) => item(i));
  const finished = new Set<string>();
  let runs = 0;
  let reads = 0;
  let large = 0;
  const lane = new LiveRecovery({
    sessionId: "s",
    delayMs: 0,
    process: (group) => {
      for (const { utterance } of group.turns) {
        runs++;
        if (utterance.embedding || utterance.embeddingPromise) {
          large++;
        }
        finished.add(utterance.utteranceId);
      }
      return Promise.resolve([]);
    },
    exhaust: () => Promise.reject(new Error("no failures expected")),
    refill: () => {
      reads++;
      return Promise.resolve(
        queue.filter((q) => !finished.has(q.utterance.utteranceId))
      );
    },
  });
  for (const q of queue) {
    q.utterance.embedding = [1, 2];
    q.utterance.embeddingPromise = Promise.resolve([1, 2]);
    lane.defer(q);
  }
  await lane.idle();
  expect([finished.size, runs, reads, large]).toEqual([152, 152, 1, 0]);
  lane.close();
});

test("sustained pressure can borrow one recovery slot, while pending corrections hold new work", async () => {
  const gate = Promise.withResolvers<void>();
  const laneRuns: number[] = [];
  let active = 0;
  let peak = 0;
  const lane = new LiveRecovery({
    sessionId: "s",
    delayMs: 1,
    process: async (group) => {
      active++;
      peak = Math.max(peak, active);
      laneRuns.push(group.utterance.timestamp);
      await gate.promise;
      active--;
      return [];
    },
    exhaust: () => Promise.reject(new Error("not expected")),
  });
  for (let n = 1; n < 11; n++) {
    lane.defer(item(n * 3));
  }
  await new Promise((resolve) => setTimeout(resolve, 30));
  const atPeak = active;
  const done = lane.idle();
  const release = lane.holdCorrection();
  lane.defer(item(37, "Correction, please cancel the guarantee."));
  gate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const whileHeld = laneRuns.length;
  release();
  await done;
  expect([atPeak, peak, whileHeld]).toEqual([2, 2, 2]);
  expect(laneRuns[2]).toBe(37_000);
  expect(new Set(laneRuns).size).toBe(11);
  lane.close();
});

test("recovery preserves offsets across adjacent source-backed turns without borrowing stale revisions", () => {
  const a = item(1, "We offer 15%.");
  const b = item(2, "We offer 18%.");
  for (const { utterance: u } of [a, b]) {
    u[speechSource] = {
      sessionId: "s",
      utteranceId: u.utteranceId,
      text: u.text,
      revision: 1,
      complete: false,
      fragments: [
        {
          channel: 0,
          diarizationIndex: 0,
          start: u.startOffset,
          duration: 1,
          text: u.text,
          offset: 0,
        },
      ],
    };
  }
  const { utterance } = buildRecoveryBatch([a, b]);
  const source = sourceFor(utterance);
  expect(
    source?.fragments.map((f) =>
      utterance.text.slice(f.offset, f.offset + f.text.length)
    ) ?? []
  ).toEqual([a.utterance.text, b.utterance.text]);
  b.utterance.revision = 2;
  expect(sourceFor(buildRecoveryBatch([a, b]).utterance)).toBeUndefined();
});

test("a scoped retry keeps its own clause numbering in either batch order", () => {
  const retryClaims = [
    {
      claimIndex: 0,
      category: "self_contradiction" as const,
      targetUserId: "a",
    },
  ];
  const a = item(1),
    b = item(2);
  for (const rows of [
    [{ ...a, retryClaims }, b],
    [a, { ...b, retryClaims }],
  ]) {
    expect(buildRecoveryBatch(rows).turns).toEqual(rows.slice(0, 1));
  }
});

function joins(a: Utterance, b: Utterance) {
  const merger = new UtteranceMerger(400);
  merger.push(a);
  const live = merger.push(b) === null;
  const recovery =
    buildRecoveryBatch([a, b].map((utterance) => ({ utterance, attempt: 1 })))
      .turns.length === 2;
  return { live, recovery };
}

test("a shared diarization index cannot transfer a promise to a different speaker or role", () => {
  const a = turn(0, "I guarantee"),
    b = turn(1, "first place.");
  const client = {
    speakerId: "client",
    type: "EXTERNAL" as const,
    confidence: 1,
    name: "Client",
    diarizationIndices: [1001],
    isCurrentUser: false,
  };
  const first = { ...a, channel: 1, speaker: client };
  const next = { ...b, channel: 1, speaker: client };
  const separate = { live: false, recovery: false };
  expect(joins(first, next)).toEqual({ live: true, recovery: true });
  expect(
    joins(first, { ...next, speaker: { ...client, speakerId: "replacement" } })
  ).toEqual(separate);
  expect(
    joins(first, { ...next, speaker: { ...client, type: "TEAM", userId: "b" } })
  ).toEqual(separate);
  expect(
    joins(first, {
      ...next,
      utteranceId: "other",
      speaker: { ...client, diarizationIndices: [1002] },
    })
  ).toEqual(separate);
  for (const change of [
    { nameDisputed: true },
    { speakerId: "spk_1999" },
    { diarizationIndices: [1999], speakerId: "spk_1999" },
  ]) {
    const speaker = { ...client, ...change };
    expect(joins({ ...first, speaker }, { ...next, speaker })).toEqual(
      separate
    );
  }
});

test("recovery refuses disputed and fallback remote speech even with positive role confidence", () => {
  for (const change of [
    { nameDisputed: true },
    { speakerId: "spk_1999" },
    { diarizationIndices: [1999], speakerId: "spk_1999" },
  ]) {
    const speaker = { ...turn(1).speaker, ...change, isCurrentUser: false };
    expect(
      joins(
        { ...turn(1), channel: 1, speaker },
        { ...turn(2), channel: 1, speaker }
      ).recovery
    ).toBe(false);
  }
});

test("a stable authenticated microphone may carry a trailing negation across finals", () => {
  const speaker = { ...turn(0).speaker, diarizationIndices: [999] };
  expect(
    joins(
      { ...turn(0, "We will"), speaker },
      { ...turn(1, "not approve this."), speaker }
    )
  ).toEqual({ live: true, recovery: true });
});

test("deferred evidence retains the voice indices captured before an in-place reassignment", async () => {
  const source = item(1);
  const voices: number[][] = [];
  const lane = new LiveRecovery({
    sessionId: "s",
    delayMs: 0,
    process: (batch) => {
      voices.push([...batch.utterance.speaker.diarizationIndices]);
      return Promise.resolve([]);
    },
    exhaust: () => Promise.reject(new Error("unexpected exhaustion")),
  });
  lane.defer(source);
  source.utterance.speaker.diarizationIndices[0] = 1007;
  await lane.idle();
  lane.close();
  expect(voices).toEqual([[0]]);
});

test("a paused lane wakes for local work and rechecks the provider before taking the next batch", async () => {
  const paused = Promise.withResolvers<void>();
  const local = Promise.withResolvers<void>();
  const started: string[] = [];
  const lane = new LiveRecovery({
    sessionId: "s",
    delayMs: 1,
    cooldownMs: () => {
      paused.resolve();
      return 60_000;
    },
    offline: (t) => t.utterance.utteranceId === "t2",
    process: (group) => {
      started.push(...group.turns.map((t) => t.utterance.utteranceId));
      local.resolve();
      return Promise.resolve([]);
    },
    exhaust: () => Promise.reject(new Error("unexpected exhaustion")),
  });
  try {
    lane.defer(item(1));
    await paused.promise;
    lane.defer(item(2));
    await local.promise;
    lane.beginDrain();
    await lane.idle();
    expect(started).toEqual(["t2"]);
  } finally {
    lane.close();
  }
}, 1000);
