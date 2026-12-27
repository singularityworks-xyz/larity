import { expect, test } from "bun:test";
import { storedAnalysis } from "../../analysis/live/checkpoints";
import { SpeakerIdentifier } from "./identifier";
import { readSpeakerMappings } from "./mappings";

const members = [
  { id: "m1", name: "Riley Park" },
  { id: "m2", name: "Kai Reyes" },
];

test("the fallback system speaker never binds to one person, even during teammate activity", () => {
  const id = new SpeakerIdentifier("s");
  const now = Date.now();
  id.registerTeamMember("member", "Taylor", "participant");
  id.processVadSignal({
    sessionId: "s",
    userId: "member",
    role: "participant",
    type: "vad_speaking",
    clientSendTs: now,
    serverReceiveTs: now,
  });
  id.processSttPartial(1999, now);
  expect(id.identifySpeakerForFinal(1999, now).userId).toBeUndefined();
  expect(id.getSpeakerMapping(1999)).toBeUndefined();
});

test("legacy UI keys and numeric confirmations restore a real remote speaker without implying team access", () => {
  const map = readSpeakerMappings({ spk_1003: "m1", "1001": "m2" }, members);
  expect(map.size).toBe(2);
  const identifier = new SpeakerIdentifier("s");
  identifier.hydrate(map);
  const speaker = identifier.identifySpeakerForFinal(1003, 10);
  expect(speaker).toMatchObject({
    name: "Riley Park",
    type: "EXTERNAL",
    speakerId: "spk_1003",
    isCurrentUser: false,
    diarizationIndices: [1003],
    confidence: 1,
  });
  expect(speaker.userId).toBeUndefined();
  expect(identifier.identifySpeakerForFinal(1001, 20).name).toEqual(
    "Kai Reyes"
  );
  const state = identifier.exportSessionState();
  const restored = readSpeakerMappings(state.speakerMappings, members);
  expect(restored.get(1001)?.clientMemberId).toBe("m2");
  expect(readSpeakerMappings(state.speakerMappings, []).size).toBe(0);
});
test("a newer canonical contact wins over the sidebar alias without guessing a missing roster entry", () => {
  expect(
    readSpeakerMappings({ "1001": "m1", spk_1001: "m2" }, members).get(1001)
      ?.speaker.name
  ).toBe("Riley Park");
  expect(
    readSpeakerMappings({ spk_1001: "m2", "1001": "removed" }, members).size
  ).toBe(0);
});
test("invalid records and microphone assignments cannot overwrite a real teammate", () => {
  const identifier = new SpeakerIdentifier("s");
  identifier.registerTeamMember("user-a", "Speaker A", "host");
  identifier.identifySpeakerForFinal(0, 1);
  const state = identifier.exportSessionState();
  const raw = {
    ...state.speakerMappings,
    "1003": null,
    "1002": "other-client",
    spk_0: "m1",
    "1001": {},
    "1004": state.speakerMappings["0"],
    "1999": "m2",
    invalid: "m1",
  };
  const restored = readSpeakerMappings(raw, members);
  expect([...restored.keys()]).toEqual([0]);
  expect(restored.get(0)?.speaker.userId).toBe("user-a");
  expect(readSpeakerMappings([], members).size).toBe(0);
});

test("changing a contact into a teammate unlinks the external directory identity", () => {
  const identifier = new SpeakerIdentifier("s");
  identifier.hydrate(readSpeakerMappings({ "1000": "m1" }, members));
  identifier.changeParticipantRole("spk_1000", "TEAM");
  const mapping = identifier.getSpeakerMappingBySpeakerId("spk_1000");
  expect(mapping?.clientMemberId).toBeUndefined();
  expect(mapping?.speaker.type).toBe("TEAM");
  expect(mapping?.speaker.name).not.toBe("Riley Park");
});

test("legacy host records retain measured voices without carrying shared fallback numbers across restarts", () => {
  const legacy = {
    diarizationIndex: 999,
    confidence: 1,
    confirmedAt: 1,
    lastUtteranceTs: 2,
    speaker: {
      speakerId: "spk_0",
      type: "TEAM",
      userId: "owner",
      name: "Host",
      diarizationIndices: [999, 0],
      confidence: 1,
      isCurrentUser: true,
      isHost: true,
    },
  };
  const mappings = readSpeakerMappings({ "0": legacy, "999": legacy }, []);
  expect([...mappings.keys()]).toEqual([0]);
  expect(mappings.get(0)?.speaker.diarizationIndices).toEqual([0]);
  expect(mappings.get(0)?.diarizationIndex).toBe(0);
  const mixed = {
    ...legacy,
    diarizationIndex: 0,
    speaker: { ...legacy.speaker, diarizationIndices: [0, 1001] },
  };
  expect(readSpeakerMappings({ "0": mixed, "1001": mixed }, []).size).toBe(0);
});

test("restoring a legacy external role cannot reattach a prior team account", () => {
  const legacy = {
    diarizationIndex: 1003,
    confidence: 1,
    confirmedAt: 1,
    lastUtteranceTs: 2,
    speaker: {
      diarizationIndices: [1003, 1005],
      type: "EXTERNAL",
      userId: "u1",
      speakerId: "spk_0",
      name: "Member",
      confidence: 1,
      isCurrentUser: false,
    },
  };
  const restored = readSpeakerMappings(
    { 1003: legacy, 1005: legacy, 1006: "m1" },
    members
  );
  for (const index of [1003, 1005]) {
    const mapping = restored.get(index);
    expect(mapping?.speaker).toMatchObject({
      name: `Speaker ${index - 999}`,
      speakerId: `spk_${index}`,
      type: "EXTERNAL",
      diarizationIndices: [index],
    });
    expect(mapping?.speaker.userId).toBeUndefined();
    expect(mapping?.diarizationIndex).toBe(index);
  }
  expect(restored.get(1006)?.clientMemberId).toBe("m1");
});

test("reviewing a historical turn cannot transfer a role correction to another account or name", () => {
  const archive = {
    turnId: "t",
    channel: 1,
    offsetSamples: 0n,
    lengthSamples: 16_000,
    text: "A proposal.",
    analysis: { version: 1, state: "pending", attempt: 0 },
    speaker: {
      speechTimestamp: 1200,
      confidence: 1,
      isCurrentUser: false,
      type: "TEAM",
      speakerId: "spk_2",
      name: "Member",
      userId: "u1",
      diarizationIndices: [1001],
    },
  };
  const revoked = readSpeakerMappings({ "1001": "m1" }, members);
  const identity = storedAnalysis(archive, "s", revoked).utterance.speaker;
  expect(identity.nameDisputed).toBe(true);
  expect(identity.userId).toBeUndefined();
  expect(identity.name).toBe("Unknown speaker");
  const other = readSpeakerMappings({ "1002": "m2" }, members);
  expect(storedAnalysis(archive, "s", other).utterance.speaker.userId).toBe(
    "u1"
  );
  const { userId: _id, ...external } = archive.speaker;
  const roleOnly = {
    ...archive,
    speaker: {
      ...external,
      type: "EXTERNAL",
      speakerId: "spk_1001",
      name: "Speaker 2",
    },
  };
  const changedRole = readSpeakerMappings(
    {
      1001: {
        diarizationIndex: 1001,
        confidence: 1,
        confirmedAt: 1300,
        lastUtteranceTs: 1300,
        speaker: archive.speaker,
      },
    },
    members
  );
  expect(changedRole.get(1001)?.speaker.type).toBe("TEAM");
  expect(
    storedAnalysis(roleOnly, "s", changedRole).utterance.speaker.nameDisputed
  ).toBe(true);
  expect(storedAnalysis(roleOnly, "s", revoked).utterance.speaker.name).toBe(
    "Speaker 2"
  );

  const earlier = {
    ...archive,
    speaker: {
      ...external,
      type: "EXTERNAL",
      speakerId: "spk_1001",
      name: "Riley Park",
    },
  };
  expect(storedAnalysis(earlier, "s", revoked).utterance.speaker.name).toBe(
    "Riley Park"
  );
  expect(
    storedAnalysis(earlier, "s", other).utterance.speaker.nameDisputed
  ).toBe(true);
  expect(
    storedAnalysis(earlier, "s", readSpeakerMappings({ 1001: "m2" }, members))
      .utterance.speaker.nameDisputed
  ).toBe(true);
});
