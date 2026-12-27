import { expect, test } from "bun:test";
import {
  addSuggestion,
  participantName,
  readRoleChange,
  readSuggestion,
  unidentifiedReminder,
  updateSpeakerRoster,
  withoutConfirmed,
} from "./speaker-display";

const raw = {
  sessionId: "s",
  deepgramIndex: "1000",
  name: "Ari Lee",
  clientMemberId: "member",
};
const unknown = {
  id: "spk_1000",
  type: "EXTERNAL" as const,
  name: "Speaker 1",
  isHost: false,
  isSelf: false,
  confidence: 0,
  isConnected: true,
};
test("an idle voice can split into distinct external slots without another utterance", () => {
  const peer = {
    ...unknown,
    type: "TEAM" as const,
    name: "Teammate",
    id: "spk_3",
    remoteVoice: true,
  };
  const event = {
    type: "participant_role_changed",
    sessionId: "s",
    previousId: peer.id,
    speakers: [1002, 1003].map((index) => ({
      speakerId: `spk_${index}`,
      name: `Speaker ${index - 999}`,
      confidence: 1,
      type: "EXTERNAL",
      isCurrentUser: false,
      diarizationIndices: [index],
    })),
  };
  expect(readRoleChange(event, "wrong")).toBeNull();
  expect(readRoleChange({ ...event, speakers: [] }, "s")).toBeNull();
  expect(
    readRoleChange(
      {
        ...event,
        speakers: [{ ...event.speakers[0], diarizationIndices: [0] }],
      },
      "s"
    )
  ).toBeNull();
  const change = readRoleChange(event, "s");
  expect(change).toBeTruthy();
  const roster = change?.roster([peer, unknown]);
  expect(roster?.map((p) => p.id)).toEqual([
    "spk_1002",
    "spk_1000",
    "spk_1003",
  ]);
});
test("a confirmed name supersedes a local selection even if another viewer corrects it", () => {
  expect(participantName(unknown, "Ari Lee")).toBe("Ari Lee");
  expect(
    participantName({ ...unknown, confidence: 1, name: "Jo Hart" }, "Ari Lee")
  ).toBe("Jo Hart");
  expect(participantName(unknown, undefined)).toBe("Speaker 1");
});
test("the overlay and meeting use the same scoped label and dismiss only the right confirmed suggestion", () => {
  const guess = readSuggestion(raw, "s");
  if (!guess) {
    throw new Error("missing suggestion");
  }
  expect(guess.question).toBe("Is Speaker 1 Ari Lee?");
  expect(guess.question).not.toContain("member");
  const first = addSuggestion([], guess);
  expect(addSuggestion(first, guess)).toEqual(first);
  expect(withoutConfirmed(first, unknown)).toEqual(first);
  expect(
    withoutConfirmed(first, { ...unknown, id: "spk_1001", confidence: 1 })
  ).toEqual(first);
  expect(withoutConfirmed(first, { ...unknown, confidence: 1 })).toHaveLength(
    0
  );
  expect(readSuggestion(raw, "other")).toBeNull();
  expect(readSuggestion({ ...raw, name: "" }, "s")).toBeNull();
  expect(readSuggestion({ ...raw, deepgramIndex: "1999" }, "s")).toBeNull();
});
test("one low-priority host reminder covers the group after ten minutes if a client directory exists", () => {
  const turns = Array.from({ length: 10 }, (_, i) => ({
    ...unknown,
    id: `spk_${String(1000 + i)}`,
  }));
  const inputs = {
    sessionId: "s",
    isHost: true,
    rosterSize: 12,
    participants: turns,
    startedAt: 0,
    now: 600_000,
  };
  const alert = unidentifiedReminder(inputs);
  expect(alert).toMatchObject({
    routing: "personal",
    severity: "low",
    isShared: false,
    category: "unidentified_speaker",
  });
  expect(alert?.message).toContain("10");
  expect(unidentifiedReminder({ ...inputs, now: 650_000 })?.id).toBe(alert?.id);
  for (const patch of [
    { now: 599_999 },
    { isHost: false },
    { rosterSize: 0 },
    { participants: [{ ...unknown, confidence: 1 }] },
    { participants: [{ ...unknown, id: "spk_1999" }] },
  ]) {
    expect(unidentifiedReminder({ ...inputs, ...patch })).toBeNull();
  }
});

test("a corrected remote teammate leaves the roster once without removing the host or another person with the same display name", () => {
  const host = {
    ...unknown,
    id: "spk_0",
    type: "TEAM" as const,
    isHost: true,
    isSelf: true,
    name: "Host",
  };
  const peer = {
    ...unknown,
    id: "spk_1",
    type: "TEAM" as const,
    remoteVoice: true,
    name: "Jordan",
  };
  const other = { ...peer, id: "spk_2" };
  const external = { ...unknown, confidence: 1 };
  const first = updateSpeakerRoster([host, peer, other], external, peer.id);
  expect(first).toEqual([host, external, other]);
  expect(updateSpeakerRoster(first, external, peer.id)).toEqual(first);
  const another = { ...external, id: "spk_1001", name: "Speaker 2" };
  expect(updateSpeakerRoster(first, another, peer.id)).toEqual([
    host,
    external,
    other,
    another,
  ]);
  expect(updateSpeakerRoster([host, other], external, host.id)).toEqual([
    host,
    other,
    external,
  ]);
  expect(
    updateSpeakerRoster([host, peer, other, external], external, peer.id)
  ).toEqual([host, other, external]);
});
test("same-slot role and contact revisions keep the row in place", () => {
  const confirmed = { ...unknown, name: "Contact", confidence: 1 };
  const team = { ...unknown, type: "TEAM" as const, confidence: 1 };
  expect(updateSpeakerRoster([unknown], confirmed)).toEqual([confirmed]);
  expect(updateSpeakerRoster([confirmed], team, confirmed.id)).toEqual([team]);
  expect(updateSpeakerRoster([team], confirmed, team.id)).toEqual([confirmed]);
});
