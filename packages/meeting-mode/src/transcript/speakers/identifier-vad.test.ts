import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

const hsetMock = mock(() => Promise.resolve(1));
const expireMock = mock(() => Promise.resolve(1));

mock.module("@larity/db/redis", () => ({
  redis: { expire: expireMock, hset: hsetMock },
}));

afterAll(() => mock.restore());

import { SpeakerIdentifier } from "./identifier";
import type { VadSignal } from "./types";

function makeSignal(type: VadSignal["type"]): VadSignal {
  const now = Date.now();
  return {
    clientSendTs: now - 100,
    role: "participant",
    serverReceiveTs: now,
    sessionId: "test-session",
    type,
    userId: "u1",
  };
}

async function flushPersists(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("VAD single processing", () => {
  beforeEach(() => {
    hsetMock.mockClear();
    expireMock.mockClear();
  });

  test("one VAD edge produces one history entry and one Redis persist", async () => {
    const identifier = new SpeakerIdentifier("test-session");
    const signal = makeSignal("vad_speaking");

    identifier.processVadSignal(signal);
    identifier.tryLateIdentification([]);
    await flushPersists();

    const state = identifier.exportSessionState();
    expect(state.vadHistory.length).toBe(1);
    expect(hsetMock).toHaveBeenCalledTimes(1);
    expect(expireMock).toHaveBeenCalledTimes(1);
  });

  test("speaking + silence edges produce two entries and two persists", async () => {
    const identifier = new SpeakerIdentifier("test-session");

    identifier.processVadSignal(makeSignal("vad_speaking"));
    identifier.processVadSignal(makeSignal("vad_silence"));
    await flushPersists();

    const state = identifier.exportSessionState();
    expect(state.vadHistory.length).toBe(2);
    expect(state.vadHistory.map((entry) => entry.type)).toEqual([
      "vad_speaking",
      "vad_silence",
    ]);
    expect(hsetMock).toHaveBeenCalledTimes(2);
    expect(expireMock).toHaveBeenCalledTimes(2);
  });

  test("late identification still correlates without reprocessing", () => {
    const identifier = new SpeakerIdentifier("test-session");
    identifier.registerTeamMember("u1", "Ada", "participant");

    const now = Date.now();
    identifier.processVadSignal({
      clientSendTs: now - 100,
      role: "participant",
      serverReceiveTs: now,
      sessionId: "test-session",
      type: "vad_speaking",
      userId: "u1",
    });

    const found = identifier.tryLateIdentification([
      { diarizationIndex: 1002, timestamp: now - 50 },
    ]);

    expect(found.length).toBe(1);
    expect(found[0]?.speaker.userId).toBe("u1");
    expect(identifier.exportSessionState().vadHistory.length).toBe(1);
  });
});

test("an explicit remote role remains distinct from fallback channel attribution across finalization, late VAD and hydration", () => {
  const speaker = new SpeakerIdentifier("s");
  const now = Date.now();
  expect(speaker.identifySpeakerForFinal(1004, now).confidence).toBe(0);
  speaker.changeParticipantRole("spk_1004", "EXTERNAL");
  expect(speaker.identifySpeakerForFinal(1004, now + 1)).toMatchObject({
    type: "EXTERNAL",
    confidence: 1,
  });
  const restored = new SpeakerIdentifier("s");
  restored.hydrate(speaker.getAllMappings());
  restored.processVadSignal({ ...makeSignal("vad_speaking"), sessionId: "s" });
  expect(
    restored.tryLateIdentification([{ diarizationIndex: 1004, timestamp: now }])
  ).toEqual([]);
  expect(restored.identifySpeakerForFinal(1004, now + 2)).toMatchObject({
    type: "EXTERNAL",
    confidence: 1,
  });
});

function activity(
  userId: string,
  at: number,
  type: VadSignal["type"] = "vad_speaking"
): VadSignal {
  return {
    sessionId: "voice",
    role: "participant",
    userId,
    clientSendTs: at,
    serverReceiveTs: at,
    type,
  };
}

test("a silence edge after reconnect cannot assign an external voice to a teammate", () => {
  const id = new SpeakerIdentifier("voice");
  const t = Date.now();
  id.registerTeamMember("u1", "Ada", "participant");
  id.processVadSignal(activity("u1", t, "vad_silence"));
  expect(
    id.tryLateIdentification([{ diarizationIndex: 1002, timestamp: t - 30 }])
  ).toEqual([]);
  expect(id.identifySpeakerForFinal(1002, t).userId).toBeUndefined();
});

test("conflicting activity received between a partial and its final leaves the voice unidentified", () => {
  const id = new SpeakerIdentifier("voice");
  const t = Date.now();
  id.registerTeamMember("u1", "Ada", "participant");
  id.registerTeamMember("u2", "Bea", "participant");
  id.processVadSignal(activity("u1", t));
  id.processSttPartial(1002, t);
  id.processVadSignal(activity("u2", t));
  expect(id.identifySpeakerForFinal(1002, t).userId).toBeUndefined();
  expect(id.getSpeakerMapping(1002)).toBeUndefined();
});

test("a provisional speaker cannot bypass the configured number of confirmations", () => {
  const id = new SpeakerIdentifier("voice", { minConfirmationSignals: 2 });
  const t = Date.now();
  id.registerTeamMember("u1", "Ada", "participant");
  id.processVadSignal(activity("u1", t));
  id.processSttPartial(1002, t);
  expect(id.identifySpeakerForFinal(1002, t).userId).toBeUndefined();
  expect(id.identifySpeakerForFinal(1002, t + 500).userId).toBe("u1");
});

test("a sparse restore and subsequent join cannot share a teammate’s speaker identity", () => {
  const t = Date.now();
  const prior = new SpeakerIdentifier("voice");
  prior.registerTeamMember("host", "Host", "host");
  prior.registerTeamMember("u1", "Ada", "participant");
  prior.processVadSignal(activity("u1", t));
  const before = prior.identifySpeakerForFinal(1002, t);
  expect(before.userId).toBe("u1");
  const restored = new SpeakerIdentifier("voice");
  restored.hydrate(prior.getAllMappings());
  restored.registerTeamMember("u2", "Bea", "participant");
  restored.processVadSignal(activity("u2", t + 3000));
  const other = restored.identifySpeakerForFinal(1003, t + 3000);
  expect(other.userId).toBe("u2");
  expect(other.speakerId).not.toBe(before.speakerId);
  expect(restored.getSpeakerMapping(1002)?.speaker.diarizationIndices).toEqual([
    1002,
  ]);
});

test("revisiting the same final during late VAD cannot count as a second confirmation", () => {
  const id = new SpeakerIdentifier("voice", { minConfirmationSignals: 2 });
  const t = Date.now();
  id.registerTeamMember("u1", "Ada", "participant");
  id.processVadSignal(activity("u1", t));
  expect(id.identifySpeakerForFinal(1002, t).userId).toBeUndefined();
  expect(
    id.tryLateIdentification([{ diarizationIndex: 1002, timestamp: t }])
  ).toEqual([]);
  expect(id.identifySpeakerForFinal(1002, t + 500).userId).toBe("u1");
});

test("a stale or malformed role change cannot take over an assigned voice or the microphone", () => {
  const id = new SpeakerIdentifier("voice");
  const t = Date.now();
  id.registerTeamMember("u1", "Ada", "participant");
  id.processVadSignal(activity("u1", t));
  expect(id.identifySpeakerForFinal(1007, t).userId).toBe("u1");
  for (const key of [
    "invalid",
    "spk_1002_old",
    "spk_1007",
    "spk_1008.0",
    "spk_-1",
    "spk_9999",
  ]) {
    id.changeParticipantRole(key, "EXTERNAL");
  }
  expect([...id.getAllMappings().keys()]).toEqual([1007]);
  expect(id.identifySpeakerForFinal(1007, t + 500).userId).toBe("u1");
});

test("the roster name replaces the fallback ID when a join arrives after the first voice signal", () => {
  const id = new SpeakerIdentifier("voice");
  const t = Date.now();
  id.processVadSignal(activity("u1", t));
  expect(id.identifySpeakerForFinal(1002, t).userId).toBe("u1");
  id.registerTeamMember("u1", "Ada", "participant");
  expect(id.identifySpeakerForFinal(1002, t + 200).name).toBe("Ada");
});

test("a reused voice number cannot address a private warning to a teammate during another participant’s speech", () => {
  const id = new SpeakerIdentifier("voice");
  const t = Date.now() - 8000;
  id.registerTeamMember("u1", "Ada", "participant");
  id.registerTeamMember("u2", "Bea", "participant");
  id.processVadSignal(activity("u1", t));
  expect(id.identifySpeakerForFinal(1003, t).userId).toBe("u1");
  id.processVadSignal(activity("u1", t + 1000, "vad_silence"));
  id.processVadSignal(activity("u2", t + 2000));
  expect(id.identifySpeakerForFinal(1003, t + 900).userId).toBe("u1");
  const conflict = id.identifySpeakerForFinal(1003, t + 2100);
  expect(conflict.userId).toBeUndefined();
  expect(conflict).toMatchObject({
    type: "EXTERNAL",
    confidence: 0,
    nameDisputed: true,
  });
  expect(id.getSpeakerMapping(1003)?.speaker.userId).toBe("u1");
  id.processVadSignal(activity("u2", t + 3000, "vad_silence"));
  id.processVadSignal(activity("u1", t + 3500));
  expect(id.identifySpeakerForFinal(1003, t + 3600).userId).toBe("u1");
});

test("single track host speech does not interfere with a known remote participant", () => {
  const id = new SpeakerIdentifier("voice");
  const t = Date.now() - 500;
  id.registerTeamMember("owner", "Host", "host");
  id.registerTeamMember("u1", "Ada", "participant");
  id.processVadSignal(activity("u1", t));
  expect(id.identifySpeakerForFinal(1004, t).userId).toBe("u1");
  id.processVadSignal({ ...activity("owner", t + 100), role: "host" });
  expect(id.identifySpeakerForFinal(1004, t + 100).userId).toBe("u1");
  expect(id.identifySpeakerForFinal(0, t + 100).userId).toBe("owner");
});

test("a missing microphone label represents only the joined host and never becomes a stable voice number", () => {
  const id = new SpeakerIdentifier("voice");
  const t = Date.now();
  id.registerTeamMember("u1", "Ada", "participant");
  id.processVadSignal(activity("u1", t));
  expect(id.identifySpeakerForFinal(999, t).userId).toBeUndefined();
  id.registerTeamMember("u2", "Host", "host");
  const known = id.identifySpeakerForFinal(0, t);
  const fallback = id.identifySpeakerForFinal(999, t);
  expect(fallback).toMatchObject({
    speakerId: known.speakerId,
    name: "Host",
    userId: "u2",
    isHost: true,
    isCurrentUser: true,
    type: "TEAM",
    diarizationIndices: [999],
  });
  expect(known.diarizationIndices).toEqual([0]);
  expect(id.getSpeakerMapping(999)).toBeUndefined();
  expect(id.identifySpeakerForFinal(1999, t).userId).toBeUndefined();
});

test("a restored microphone fallback cannot bind the next host or a participant without a role", () => {
  const t = Date.now();
  const id = new SpeakerIdentifier("voice");
  id.hydrate(
    new Map([
      [
        999,
        {
          diarizationIndex: 999,
          confidence: 1,
          confirmedAt: t,
          lastUtteranceTs: t,
          speaker: {
            speakerId: "spk_1",
            type: "TEAM",
            userId: "former",
            name: "Former host",
            diarizationIndices: [999],
            confidence: 1,
            isCurrentUser: true,
            isHost: true,
          },
        },
      ],
    ])
  );
  id.changeParticipantRole("spk_999", "TEAM");
  id.processVadSignal({ ...activity("guest", t), role: undefined });
  id.processSttPartial(999, t);
  expect(
    id.tryLateIdentification([{ diarizationIndex: 999, timestamp: t }])
  ).toEqual([]);
  expect(id.identifySpeakerForFinal(999, t).userId).toBeUndefined();
  id.registerTeamMember("current", "Current host", "host");
  expect(id.identifySpeakerForFinal(999, t).userId).toBe("current");
  expect(id.getSpeakerMapping(999)).toBeUndefined();
});
