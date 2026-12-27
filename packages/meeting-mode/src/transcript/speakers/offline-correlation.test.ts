import { expect, test } from "bun:test";
import { createUnidentifiedSpeaker, type Utterance } from "../utterances/types";
import { readSpeakerMappings } from "./mappings";
import { processOfflineCorrelation } from "./offline-correlation";

const members = [
  { id: "a", name: "Ada Grey" },
  { id: "b", name: "Ali Brown" },
];
const speakerMappings = Object.fromEntries(
  readSpeakerMappings({ "1000": "a", spk_1001: "b" }, members)
);
function turn(
  index: number,
  startOffset = 10,
  duration = 2,
  channel = 1
): Utterance {
  return {
    utteranceId: "live",
    sessionId: "s",
    channel,
    speaker: createUnidentifiedSpeaker(index),
    startOffset,
    duration,
    timestamp: 10_000,
    text: "Thanks for the report.",
    wordCount: 4,
    mergedCount: 1,
    confidenceScore: 1,
  };
}
function correlate(
  liveUtterances: Utterance[],
  mappings = speakerMappings,
  text = "Thanks for the report."
) {
  return processOfflineCorrelation({
    batchSegments: [
      {
        id: "batch",
        timestamp: 10,
        duration: 2,
        text,
        speaker: "Speaker 0",
        channel: 1,
      },
    ],
    liveUtterances,
    connectionStartTime: 0,
    hostName: "Host",
    clientName: "Acme",
    sessionState: {
      speakerMappings: mappings,
      teamMembers: [],
      vadHistory: [],
    },
  })[0];
}

test("an offline speaker number can change across channels, chunks and recognizers", () => {
  expect(correlate([turn(1001)])).toMatchObject({
    speaker: "Ali Brown",
    clientMemberId: "b",
    speakerType: "EXTERNAL",
  });
  expect(correlate([turn(1000, 10, 0.9), turn(1000, 11, 1)])).toMatchObject({
    speaker: "Ada Grey",
    clientMemberId: "a",
  });
});
test("overlap must be substantial, unambiguous, and on the same channel before attributing a client", () => {
  for (const live of [
    [],
    [turn(1000, 10, 2, 0)],
    [turn(1000, 7)],
    [turn(1000, 10, 0.5)],
    [turn(1000), turn(1001)],
    [turn(1001, 10, 1), turn(1000, 11, 1)],
    [turn(1000), turn(1002, 11, 1)],
  ]) {
    const result = correlate(live);
    expect(result?.clientMemberId).toBeUndefined();
    expect(members.map((m) => m.name)).not.toContain(result?.speaker);
  }
});
test("a deleted contact cannot be restored through stale live text or VAD data", () => {
  const previous = turn(1000);
  previous.speaker = { ...previous.speaker, confidence: 1, name: "Ada Grey" };
  const result = correlate([previous], {});
  expect(result?.speaker).not.toBe("Ada Grey");
  expect(result?.clientMemberId).toBeUndefined();
});

test("conflicting self introductions cannot transfer an earlier contact into saved speech", () => {
  const conflicting = "Hi, my name is Alex Chen.";
  const live = turn(1000);
  const disputed = {
    ...live,
    speaker: { ...live.speaker, nameDisputed: true },
  };
  for (const seg of [
    correlate([{ ...live, text: conflicting }]),
    correlate([live], speakerMappings, conflicting),
    correlate([disputed]),
  ]) {
    expect(seg?.clientMemberId).toBeUndefined();
    expect(seg?.speaker).not.toBe("Ada Grey");
  }
  expect(
    correlate([{ ...live, text: "Alex Chen, over to you." }])?.clientMemberId
  ).toBe("a");
});

test("an introduction on the same index later in a long meeting does not backfill earlier anonymous speech", () => {
  const introduction = { ...turn(1000, 650), text: "My name is Ada Grey." };
  expect(correlate([turn(1000), introduction])?.clientMemberId).toBeUndefined();
  const active = turn(1000);
  active.speaker = { ...active.speaker, name: "Ada Grey", confidence: 1 };
  expect(correlate([active, introduction])?.clientMemberId).toBe("a");
  expect(correlate([turn(1001), introduction])?.clientMemberId).toBe("b");
});

test("a repeated self-introduction keeps the earlier verified starting point", () => {
  const intro = { ...turn(1000, 2), text: "Hello. My name is Ada Grey." };
  expect(
    correlate([intro, turn(1000), { ...intro, startOffset: 20 }])
      ?.clientMemberId
  ).toBe("a");
});

test("a first name used for confirmation cannot be applied before it was spoken", () => {
  const after = { ...turn(1000, 13), text: "Hi, I'm Ada." };
  expect(correlate([turn(1000), after])?.clientMemberId).toBeUndefined();
  expect(
    correlate([turn(1000), { ...after, startOffset: 3 }])?.clientMemberId
  ).toBe("a");
});

test("older saved turns without dispute metadata stay unnamed until a matching full name", () => {
  const conflict = { ...turn(1000, 0), text: "My name is Alex Ward." };
  const partial = { ...turn(1000, 3), text: "Hi, I'm Ada." };
  const full = { ...turn(1000, 6), text: "I'm Ada Grey." };
  expect(correlate([conflict, turn(1000)])?.clientMemberId).toBeUndefined();
  expect(
    correlate([conflict, partial, turn(1000)])?.clientMemberId
  ).toBeUndefined();
  expect(correlate([conflict, partial, full, turn(1000)])?.clientMemberId).toBe(
    "a"
  );
  expect(correlate([conflict, turn(1001)])?.clientMemberId).toBe("b");
});

test("confirming a role or a different name does not make earlier speech belong to a later introduction", () => {
  const intro = { ...turn(1000, 25), text: "My name is Ada Grey." };
  for (const name of ["Speaker 1", "Speaker 1001", "Ali Brown"]) {
    const earlier = turn(1000);
    earlier.speaker = { ...earlier.speaker, name, confidence: 1 };
    expect(correlate([earlier, intro])?.clientMemberId).toBeUndefined();
  }
});

test("an explicit denial blocks later archive attribution until the same full name is reintroduced", () => {
  const denial = { ...turn(1000, 1), text: "I'm not Ada Grey." };
  const reintroduction = { ...turn(1000, 6), text: "My name is Ada Grey." };
  expect(correlate([denial, turn(1000)])?.clientMemberId).toBeUndefined();
  const question = { ...turn(1000, 4), text: "Hi, this is Ada Grey, correct?" };
  expect(
    correlate([denial, question, turn(1000)])?.clientMemberId
  ).toBeUndefined();
  expect(correlate([denial, reintroduction, turn(1000)])?.clientMemberId).toBe(
    "a"
  );
  expect(
    correlate([{ ...denial, text: "I'm not Ada Grey's manager." }, turn(1000)])
      ?.clientMemberId
  ).toBe("a");
});

function teammate(userId: string, startOffset = 10, duration = 2): Utterance {
  const active = turn(1002, startOffset, duration);
  active.speaker = {
    ...active.speaker,
    type: "TEAM",
    confidence: 1,
    name: "Stale display name",
    userId,
  };
  return active;
}

function archiveTeam(
  liveUtterances: Utterance[],
  activeIds: string[] = [],
  mappings = {}
) {
  return processOfflineCorrelation({
    batchSegments: [
      {
        id: "batch",
        timestamp: 10,
        duration: 2,
        text: "Thanks for the report.",
        speaker: "Speaker 0",
        channel: 1,
      },
    ],
    liveUtterances,
    connectionStartTime: 0,
    hostName: "Host",
    clientName: "Acme",
    sessionState: {
      speakerMappings: mappings,
      teamMembers: [
        { userId: "h", name: "Host", role: "host" },
        { userId: "u", name: "Current", role: "participant" },
        { userId: "v", name: "Other", role: "participant" },
      ],
      vadHistory: activeIds.flatMap((userId) => [
        { userId, type: "vad_speaking" as const, adjustedTs: 10_000 },
        { userId, type: "vad_silence" as const, adjustedTs: 12_000 },
      ]),
    },
  })[0];
}

test("older team turns and matching VAD cannot override a newer manual role", () => {
  const prior = teammate("u");
  const changed = {
    1002: {
      diarizationIndex: 1002,
      speaker: { ...createUnidentifiedSpeaker(1002), confidence: 1 },
      confidence: 1,
      confirmedAt: 20,
      lastUtteranceTs: 20,
    },
  };
  for (const active of [[], ["u"]]) {
    expect(archiveTeam([prior], active, changed)?.speakerType).toBe("EXTERNAL");
    expect(
      archiveTeam([prior], active, { 1004: changed[1002] })?.speakerType
    ).toBe("TEAM");
  }
});

test("saved teammate speech takes its name and role from the current roster", () => {
  expect(archiveTeam([teammate("u")])).toMatchObject({
    speaker: "Current",
    speakerType: "TEAM",
  });
  expect(archiveTeam([teammate("h")])?.speakerType).toBe("EXTERNAL");
  expect(archiveTeam([], ["removed"])?.speakerType).toBe("EXTERNAL");
});

test("repeating a nearby teammate phrase cannot claim disputed or mixed speech", () => {
  const disputed = turn(1003);
  disputed.speaker.nameDisputed = true;
  for (const live of [
    [teammate("u", 8), disputed],
    [teammate("u", 11.95), disputed],
    [teammate("u"), teammate("v")],
    [teammate("u", 11.95)],
  ]) {
    expect(archiveTeam(live)?.speakerType).toBe("EXTERNAL");
  }
});

test("a prior unrelated external turn cannot suppress a current participant's VAD", () => {
  expect(archiveTeam([turn(1000, 8)], ["u"])).toMatchObject({
    speaker: "Current",
    speakerType: "TEAM",
  });
});

test("conflicting live and VAD identities cannot fall back to the first text match", () => {
  for (const active of [["v"], ["u", "v"]]) {
    expect(archiveTeam([teammate("u")], active)?.speakerType).toBe("EXTERNAL");
  }
});

test("teammate fallback counts distinct audio time and requires the correct channel", () => {
  expect(
    archiveTeam([teammate("u", 10, 1), teammate("u", 11, 0.5)])?.speaker
  ).toBe("Current");
  for (const live of [
    [teammate("u", 10, 1), teammate("u", 10, 1)],
    [{ ...teammate("u"), channel: 0 }],
    [{ ...teammate("u"), channel: undefined }],
    [{ ...teammate("u"), text: "Completely different words." }],
  ]) {
    expect(archiveTeam(live)?.speakerType).toBe("EXTERNAL");
  }
});

test("a denial in a batch segment suspends only the aligned live voice until a full match", () => {
  const sequence = [
    [1000, "Earlier remarks."],
    [1000, "I'm not Ada Grey."],
    [1000, "The next item."],
    [1001, "Another item."],
    [1000, "Hi, I'm Ada."],
    [1000, "My name is Ada Grey."],
    [1000, "I agree."],
  ] as const;
  const liveUtterances = sequence.map(([index], i) => {
    const live = turn(index, i * 3);
    if (i === 0) {
      live.speaker = { ...live.speaker, name: "Ada Grey", confidence: 1 };
    }
    return live;
  });
  const batchSegments = sequence.map(([, text], i) => ({
    channel: 1,
    duration: 2,
    id: String(i),
    speaker: "Speaker 0",
    text,
    timestamp: i * 3,
  }));
  const results = processOfflineCorrelation({
    batchSegments: batchSegments.reverse(),
    liveUtterances,
    connectionStartTime: 0,
    hostName: "Host",
    sessionState: { speakerMappings, teamMembers: [], vadHistory: [] },
  });
  expect(results.map((s) => s.id)).toEqual(batchSegments.map((s) => s.id));
  expect(results.reverse().map((s) => s.clientMemberId)).toEqual([
    "a",
    undefined,
    undefined,
    "b",
    undefined,
    "a",
    "a",
  ]);
});

test("a mixed or weakly aligned batch introduction cannot suspend another voice", () => {
  for (const uncertain of [
    [turn(1000, 0), turn(1001, 0)],
    [turn(1000, 0, 0.5)],
    [turn(1000, 0, 2, 0)],
  ]) {
    const results = processOfflineCorrelation({
      batchSegments: [
        {
          id: "conflict",
          timestamp: 0,
          duration: 2,
          channel: 1,
          speaker: "Speaker 0",
          text: "My name is Alex Chen.",
        },
        {
          id: "later",
          timestamp: 10,
          duration: 2,
          channel: 1,
          speaker: "Speaker 0",
          text: "Okay.",
        },
      ],
      liveUtterances: [...uncertain, turn(1000)],
      connectionStartTime: 0,
      hostName: "Host",
      sessionState: { speakerMappings, teamMembers: [], vadHistory: [] },
    });
    expect(results.map((s) => s.clientMemberId)).toEqual([undefined, "a"]);
  }
});

test("a batch denial covers split fragments of the same turn and a full live reintroduction restores the name", () => {
  const first = turn(1000, 0, 1);
  first.speaker = { ...first.speaker, name: "Ada Grey", confidence: 1 };
  const next = { ...turn(1000, 3, 1), text: "My name is Ada Grey." };
  const result = processOfflineCorrelation({
    batchSegments: [
      "Thanks.",
      "Wait.",
      "I'm not Ada Grey.",
      "Here.",
      "We agree.",
    ].map((text, i) => ({
      channel: 1,
      duration: 1,
      id: String(i),
      timestamp: i,
      speaker: "Speaker 0",
      text,
    })),
    liveUtterances: [first, turn(1000, 1, 2), next, turn(1000, 4, 1)],
    connectionStartTime: 0,
    hostName: "Host",
    sessionState: { speakerMappings, teamMembers: [], vadHistory: [] },
  });
  expect(result.map((segment) => segment.clientMemberId)).toEqual([
    "a",
    undefined,
    undefined,
    "a",
    "a",
  ]);
});

test("a first batch introduction does not name earlier anonymous speech", () => {
  const result = processOfflineCorrelation({
    batchSegments: ["Thanks.", "My name is Ada Grey."].map((text, i) => ({
      channel: 1,
      duration: 1,
      id: String(i),
      timestamp: i,
      speaker: "Speaker 0",
      text,
    })),
    liveUtterances: [turn(1000, 0, 1), turn(1000, 1, 1)],
    connectionStartTime: 0,
    hostName: "Host",
    sessionState: { speakerMappings, teamMembers: [], vadHistory: [] },
  });
  expect(result.map((segment) => segment.clientMemberId)).toEqual([
    undefined,
    "a",
  ]);
});
