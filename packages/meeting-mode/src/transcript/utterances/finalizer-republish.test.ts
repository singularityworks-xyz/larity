import { describe, expect, test } from "bun:test";
import type { SttResult } from "@larity/stt";
import { SpeakerIdentifier } from "../speakers/identifier";
import { readSpeakerMappings } from "../speakers/mappings";
import type { UtterancePublishOptions } from "./finalizer";
import { UtteranceFinalizer } from "./finalizer";
import { sourceFor } from "./source";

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

test("identical text after a capture pause remains a separate utterance", async () => {
  const published: string[] = [];
  const finalizer = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    { dependencies: finalizerDependencies }
  );
  finalizer.onUtterancePublished((turn) => {
    published.push(turn.utteranceId);
    return Promise.resolve();
  });
  const first = { ...makeFinal(0, "Sign the contract now."), channel: 0 };
  await finalizer.process(first);
  await finalizer.process({
    ...first,
    channel: 1,
    diarizationIndex: 1000,
    speechTimestamp: first.speechTimestamp + 30_000,
    start: 0.032,
  });
  await finalizer.closeSession("test-session");
  expect(published).toEqual(["test-session:0", "test-session:1"]);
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

for (const timing of ["before", "after"] as const) {
  test(`confirmation ${timing} a competing introduction cannot name another voice on the same index`, async () => {
    const session = "test-session";
    const finalizer = new UtteranceFinalizer(
      {
        hset: () => Promise.resolve(0),
        publish: () => Promise.resolve(1),
      },
      { dependencies: finalizerDependencies, mergerGroupingMs: 400 }
    );
    const identifier = new SpeakerIdentifier(session);
    finalizer.registerSpeakerIdentifier(session, identifier);
    const mappings = readSpeakerMappings({ "1000": "a" }, [
      { id: "a", name: "Avery Shah" },
    ]);
    const mapping = mappings.get(1000);
    if (!mapping) {
      throw new Error("Fixture mapping missing");
    }
    const latest = new Map<string, [string, string, number]>();
    finalizer.onUtterancePublished((turn) => {
      latest.set(turn.utteranceId, [
        turn.text,
        turn.speaker.name,
        turn.speaker.confidence,
      ]);
      return Promise.resolve();
    });
    const origin = Date.now() - 9000;
    const say = (start: number, transcript: string) =>
      finalizer.process({
        ...makeFinal(1000, transcript),
        start,
        speechTimestamp: origin + start * 1000,
      });
    if (timing === "before") {
      identifier.hydrate(mappings);
    }
    await say(0, "My name is Avery Shah.");
    await say(1.05, "Hello. This is Alex.");
    await say(3, "I am calling about the renewal.");
    if (timing === "after") {
      identifier.hydrate(mappings);
      await finalizer.processRetroactiveIdentification(
        session,
        1000,
        mapping.speaker
      );
    }
    await say(5, "Thank you for attending.");
    await say(7, "My name is Avery Shah.");
    await finalizer.closeSession(session);
    expect([...latest.values()]).toEqual([
      ["My name is Avery Shah.", "Avery Shah", 1],
      ["Hello. This is Alex.", "Unknown speaker", 0],
      ["I am calling about the renewal.", "Unknown speaker", 0],
      ["Thank you for attending.", "Unknown speaker", 0],
      ["My name is Avery Shah.", "Avery Shah", 1],
    ]);
  });
}

for (const intro of [
  "Hello. My name is Avery Shah.",
  "I'm Avery Shah.",
  "I'm avery shah.",
  "Hi, I'm Avery.",
  "I'm Avery.",
]) {
  test(`confirming "${intro}" never transfers the new contact to earlier anonymous speech`, async () => {
    const session = "test-session";
    const finalizer = new UtteranceFinalizer(
      {
        hset: () => Promise.resolve(0),
        publish: () => Promise.resolve(1),
      },
      { dependencies: finalizerDependencies, mergerGroupingMs: 120 }
    );
    const latest = new Map<string, string>();
    finalizer.onUtterancePublished((t) => {
      latest.set(t.utteranceId, t.speaker.name);
      return Promise.resolve();
    });
    await finalizer.process(makeFinal(1000, "The review is ready."));
    await finalizer.process({
      ...makeFinal(1000, intro),
      start: 2,
    });
    await finalizer.process({ ...makeFinal(1001, "Thank you."), start: 4 });
    await finalizer.processRetroactiveIdentification(session, 1000, {
      speakerId: "spk_1000",
      diarizationIndices: [1000],
      confidence: 1,
      isCurrentUser: false,
      name: "Avery Shah",
      type: "EXTERNAL",
    });
    await finalizer.closeSession(session);
    expect([...latest.values()]).toEqual([
      "Unknown speaker",
      "Avery Shah",
      "Speaker 2",
    ]);
  });
}

test("a denial survives speech merging and late confirmation until a full reintroduction", async () => {
  const session = "test-session";
  const finalizer = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    { dependencies: finalizerDependencies, mergerGroupingMs: 400 }
  );
  const identifier = new SpeakerIdentifier(session);
  finalizer.registerSpeakerIdentifier(session, identifier);
  const latest = new Map<string, string>();
  finalizer.onUtterancePublished((turn) => {
    latest.set(turn.utteranceId, turn.speaker.name);
    return Promise.resolve();
  });
  const origin = Date.now() - 12_000;
  const say = (start: number, text: string) =>
    finalizer.process({
      ...makeFinal(1000, text),
      start,
      speechTimestamp: origin + start * 1000,
    });
  await say(0, "Hi, my name's Avery Shah.");
  await say(1.05, "I'm not Avery Shah.");
  await say(3, "I'm following up about the schedule.");
  const mappings = readSpeakerMappings({ "1000": "a" }, [
    { id: "a", name: "Avery Shah" },
  ]);
  identifier.hydrate(mappings);
  await finalizer.processRetroactiveIdentification(
    session,
    1000,
    identifier.identifySpeakerForFinal(1000, origin + 4000)
  );
  await say(5, "Hello, this is Avery Shah, right?");
  await say(6.5, "I have another question.");
  await say(8, "Hello, this is Avery Shah speaking.");
  await finalizer.closeSession(session);
  expect([...latest.values()]).toEqual([
    "Avery Shah",
    "Unknown speaker",
    "Unknown speaker",
    "Unknown speaker",
    "Unknown speaker",
    "Avery Shah",
  ]);
});

test("detaching a teammate preserves each real voice on stored and still-pending turns", async () => {
  const session = "test-session";
  const identifier = new SpeakerIdentifier(session);
  const mappings = readSpeakerMappings(
    Object.fromEntries(
      [1000, 1001].map((index) => [
        index,
        {
          diarizationIndex: 1000,
          confidence: 1,
          confirmedAt: 0,
          lastUtteranceTs: 1,
          speaker: {
            type: "TEAM",
            confidence: 1,
            speakerId: "spk_2",
            userId: "u1",
            name: "Member",
            isCurrentUser: false,
            diarizationIndices: [1000, 1001],
          },
        },
      ])
    ),
    []
  );
  identifier.hydrate(mappings);
  const latest = new Map<string, string>();
  const finalizer = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    {
      dependencies: finalizerDependencies,
      mergerGroupingMs: 120,
      persist: (turn) => {
        latest.set(turn.utteranceId, turn.speaker.speakerId);
        return Promise.resolve();
      },
    }
  );
  finalizer.registerSpeakerIdentifier(session, identifier);
  const now = Date.now();
  await finalizer.process({
    ...makeFinal(1000, "First remark."),
    speechTimestamp: now,
  });
  await finalizer.process({
    ...makeFinal(1001, "Second remark."),
    speechTimestamp: now + 3000,
    start: 3,
  });
  expect([...latest.values()]).toEqual(["spk_2"]);
  const original = finalizer.getRecentUtterancesChronological(session)[0];
  if (!original) {
    throw new Error("missing original voice");
  }
  const pending = { ...original };
  expect(finalizer.speakerForAnalysis(pending)?.userId).toBe("u1");
  const changed = identifier.changeParticipantRole("spk_2", "EXTERNAL");
  expect(finalizer.speakerForAnalysis(pending)?.userId).toBeUndefined();
  expect(finalizer.speakerForAnalysis(pending)?.nameDisputed).toBe(true);
  await finalizer.processRetroactiveRoleChange(
    session,
    "spk_2",
    changed.map((m) => m.speaker)
  );
  expect([...latest.values()]).toEqual(["spk_1000"]);
  await finalizer.closeSession(session);
  expect([...latest.values()]).toEqual(["spk_1000", "spk_1001"]);
});

test("remote echo correction discards local speech evidence even if the new source has no words", async () => {
  for (const hasWords of [false, true]) {
    const channels: (number | undefined)[] = [];
    const finalizer = new UtteranceFinalizer(
      { hset: async () => 0, publish: async () => 1 },
      { dependencies: finalizerDependencies }
    );
    finalizer.onUtterancePublished((turn) => {
      if (turn.utteranceId === "test-session:0") {
        channels.push(sourceFor(turn)?.fragments[0]?.channel);
      }
      return Promise.resolve();
    });
    const evidence = {
      complete: true,
      parts: [
        {
          text: "$100",
          words: [
            {
              raw: "$100",
              formatted: "$100",
              startSample: 0,
              endSample: 16_000,
              confidence: 1,
              speaker: 0,
            },
          ],
        },
      ],
    };
    await finalizer.process({ ...makeFinal(0, "$100"), channel: 0 }, evidence);
    await finalizer.process({ ...makeFinal(1, "other"), start: 2 });
    await finalizer.process(
      makeFinal(1000, "$100"),
      hasWords ? evidence : undefined
    );
    await finalizer.closeSession("test-session");
    expect(channels).toEqual([0, hasWords ? 1 : undefined]);
  }
});

test("the next turn flushes on its own timer even if the previous write fails", async () => {
  const published: string[] = [];
  const finalizer = new UtteranceFinalizer(
    { hset: async () => 0, publish: async () => 1 },
    {
      dependencies: finalizerDependencies,
      mergerGapMs: 5,
      persist: (turn) =>
        turn.utteranceId === "test-session:0"
          ? Promise.reject(new Error("first write failed"))
          : Promise.resolve(),
    }
  );
  const { promise, resolve } = Promise.withResolvers<void>();
  finalizer.onUtterancePublished((turn) => {
    published.push(turn.utteranceId);
    resolve();
    return Promise.resolve();
  });
  await finalizer.process(makeFinal(5, "An earlier promise."));
  await expect(
    finalizer.process({
      ...makeFinal(6, "A later speaker."),
      speechTimestamp: Date.now() - 1000,
    })
  ).rejects.toThrow("first write failed");
  await promise;
  expect(published).toEqual(["test-session:1"]);
  await expect(finalizer.closeSession("test-session")).rejects.toThrow(
    "first write failed"
  );
});
