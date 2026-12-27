import { describe, expect, test } from "bun:test";
import type { SttResult } from "@larity/stt";
import type { UtterancePublishOptions } from "./finalizer";
import { UtteranceFinalizer } from "./finalizer";

const finalizerDependencies = {
  embedder: { embed: () => Promise.resolve([0.1, 0.2]) },
  topicManager: {
    applyTier2TopicDelta: () => Promise.resolve(),
    assignTopic: () => Promise.resolve("topic-1"),
    closeSession: () => Promise.resolve(),
    getTopics: () => [],
  },
};

function makeFinal(diarizationIndex: number, text: string): SttResult {
  return {
    channel: 1,
    confidence: 0.9,
    diarizationIndex,
    duration: 1,
    isFinal: true,
    sessionId: "test-session",
    speechTimestamp: Date.now() - 500,
    start: 0,
    transcript: text,
    ts: Date.now() - 400,
    type: "stt_final",
  };
}

describe("UtteranceFinalizer retroactive republish (P2.4)", () => {
  test("re-identification republishes with a reason instead of a fresh publish", async () => {
    const seen: Array<{ options?: UtterancePublishOptions; id: string }> = [];
    const finalizer = new UtteranceFinalizer(
      {
        hset: () => Promise.resolve(0),
        publish: () => Promise.resolve(1),
      },
      { dependencies: finalizerDependencies }
    );
    finalizer.onUtterancePublished((utterance, options) => {
      seen.push({ id: utterance.utteranceId, options });
      return Promise.resolve();
    });

    await finalizer.process(makeFinal(5, "client says we agree today"));
    await finalizer.process(makeFinal(6, "host replies with thanks now"));
    expect(seen).toEqual([{ id: "test-session:0", options: undefined }]);

    await finalizer.processRetroactiveIdentification("test-session", 5, {
      confidence: 0.9,
      diarizationIndices: [1005],
      isCurrentUser: false,
      name: "Ada",
      speakerId: "spk_5",
      type: "TEAM",
      userId: "u1",
    });

    // Same utterance id, flagged as a republish: the index.ts handler uses
    // the flag to replace the cached entry instead of re-running the pipeline.
    expect(seen).toEqual([
      { id: "test-session:0", options: undefined },
      { id: "test-session:0", options: { republish: "reidentified" } },
    ]);
  });

  test("manual role change republishes with a role_change reason", async () => {
    const seen: Array<{ options?: UtterancePublishOptions; id: string }> = [];
    const finalizer = new UtteranceFinalizer(
      {
        hset: () => Promise.resolve(0),
        publish: () => Promise.resolve(1),
      },
      { dependencies: finalizerDependencies }
    );
    finalizer.onUtterancePublished((utterance, options) => {
      seen.push({ id: utterance.utteranceId, options });
      return Promise.resolve();
    });

    await finalizer.process(makeFinal(5, "client says we agree today"));
    await finalizer.process(makeFinal(6, "host replies with thanks now"));
    await finalizer.processRetroactiveRoleChange("test-session", "spk_5", {
      confidence: 1,
      diarizationIndices: [5],
      isCurrentUser: false,
      name: "Speaker 6",
      speakerId: "spk_5",
      type: "TEAM",
      userId: "u9",
    });

    expect(seen.map((s) => s.options)).toEqual([
      undefined,
      { republish: "role_change" },
    ]);
  });
});

test("speaker corrections preserve both merged fragments and survive a Redis outage", async () => {
  const writes: string[] = [];
  const finalizer = new UtteranceFinalizer(
    {
      hset: async () => 0,
      publish: () => Promise.reject(new Error("redis offline")),
    },
    {
      dependencies: finalizerDependencies,
      generation: () => 7,
      persist: (turn) => {
        writes.push(
          [turn.utteranceId, turn.revision, turn.text, turn.speaker.name].join(
            "|"
          )
        );
        return Promise.resolve();
      },
    }
  );
  await finalizer.process(makeFinal(5, "first"));
  await finalizer.process(makeFinal(5, "second"));
  await finalizer.process(makeFinal(6, "next"));
  await finalizer.processRetroactiveIdentification("test-session", 5, {
    confidence: 1,
    diarizationIndices: [5],
    isCurrentUser: false,
    name: "Ada",
    speakerId: "spk_5",
    type: "TEAM",
    userId: "ada",
  });
  expect(writes).toEqual([
    "test-session:7:0|1|First. Second.|Speaker 6",
    "test-session:7:0|2|First. Second.|Ada",
  ]);
  await finalizer.closeSession("test-session");
});

test("optional enrichment has a hard backlog cap and cannot hold close", async () => {
  let calls = 0;
  const finalizer = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    {
      dependencies: {
        ...finalizerDependencies,
        embedder: {
          embed: () => {
            calls++;
            return Promise.withResolvers<number[]>().promise;
          },
        },
      },
    }
  );
  for (let i = 0; i < 40; i++) {
    await finalizer.process(makeFinal(i, "same"));
  }
  await finalizer.closeSession("test-session");
  expect(calls).toBe(32);
}, 1000);

test("system speech arriving after mic echo corrects one canonical turn", async () => {
  const writes: string[] = [];
  const finalizer = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    {
      dependencies: finalizerDependencies,
      persist: (t) => {
        writes.push([t.utteranceId, t.channel, t.revision].join("|"));
        return Promise.resolve();
      },
    }
  );
  await finalizer.process({ ...makeFinal(0, "same"), channel: 0 });
  await finalizer.process({ ...makeFinal(1, "other"), start: 2 });
  await finalizer.process(makeFinal(2, "same"));
  await finalizer.closeSession("test-session");
  expect(writes).toEqual([
    "test-session:0|0|1",
    "test-session:0|1|2",
    "test-session:1|1|1",
  ]);
});
test("failed canonical writes fail session close", async () => {
  const finalizer = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    {
      dependencies: finalizerDependencies,
      persist: () => Promise.reject(new Error("write failed")),
    }
  );
  await finalizer.process(makeFinal(5, "first"));
  await expect(finalizer.closeSession("test-session")).rejects.toThrow(
    "write failed"
  );
});
