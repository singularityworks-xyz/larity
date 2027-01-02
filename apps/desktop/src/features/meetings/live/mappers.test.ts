import { describe, expect, test } from "bun:test";
import {
  isBackendTopicState,
  isUtteranceTopicDelta,
  mapBackendUtteranceToLive,
  mapSpeakerToParticipant,
} from "./mappers";
import {
  participantName,
  readSuggestion,
  withoutConfirmed,
} from "./speaker-display";
import { upsertLiveUtterance } from "./transcript-state";

function makeBackendUtterance(topicId?: string) {
  return {
    confidenceScore: 0.9,
    duration: 1,
    mergedCount: 1,
    sessionId: "s1",
    speaker: {
      confidence: 0.9,
      diarizationIndices: [0],
      isCurrentUser: false,
      name: "Speaker 1",
      speakerId: "spk_0",
      type: "EXTERNAL" as const,
    },
    startOffset: 0,
    text: "hello world today",
    timestamp: 1234,
    ...(topicId === undefined ? {} : { topicId }),
    utteranceId: "s1:0",
    wordCount: 3,
  };
}

test("a speaker correction preserves local badges and the assigned topic", () => {
  const raw = makeBackendUtterance();
  const current = {
    ...mapBackendUtteranceToLive(raw),
    hasAlert: true,
    isCommitment: true,
    topicId: "topic-1",
  };
  const correction = mapBackendUtteranceToLive({
    ...raw,
    speaker: { ...raw.speaker, speakerId: "identified-speaker" },
  });
  expect(upsertLiveUtterance([current], correction)).toEqual([
    { ...current, speakerId: "identified-speaker" },
  ]);
});

describe("utterance topic deltas (P2.1)", () => {
  test("delta shape is recognized and full topic state is not a delta", () => {
    expect(
      isUtteranceTopicDelta({
        topicId: "topic_1",
        type: "utterance_topic",
        utteranceId: "s1:0",
      })
    ).toBe(true);
    expect(
      isUtteranceTopicDelta({
        label: "Delivery",
        topicId: "topic_1",
      })
    ).toBe(false);
    expect(isUtteranceTopicDelta(null)).toBe(false);
    expect(
      isUtteranceTopicDelta({ topicId: "topic_1", utteranceId: "s1:0" })
    ).toBe(false);
  });

  test("full topic state and delta classify disjointly", () => {
    expect(
      isBackendTopicState({
        label: "Delivery",
        lastUpdated: 1,
        topicId: "topic_1",
      })
    ).toBe(true);
    expect(
      isBackendTopicState({
        topicId: "topic_1",
        type: "utterance_topic",
        utteranceId: "s1:0",
      })
    ).toBe(false);
  });

  test("utterance mapping carries topicId through when present", () => {
    expect(
      mapBackendUtteranceToLive(makeBackendUtterance("topic_9")).topicId
    ).toBe("topic_9");
    expect(
      mapBackendUtteranceToLive(makeBackendUtterance()).topicId
    ).toBeUndefined();
  });
});

test("the same finalized turn shows a name for a peer and YOU only for the actual speaker", () => {
  const turn = makeBackendUtterance();
  const host = {
    ...turn.speaker,
    name: "Ari Lee",
    userId: "host",
    type: "TEAM" as const,
    isHost: true,
    isCurrentUser: true,
  };
  expect(
    mapBackendUtteranceToLive({ ...turn, speaker: host }, "peer")
  ).toMatchObject({ speakerName: "Ari Lee", speakerType: "team" });
  expect(
    mapBackendUtteranceToLive({ ...turn, speaker: host }, "host")
  ).toMatchObject({ speakerName: "YOU", speakerType: "team_self" });
  expect(mapSpeakerToParticipant(host, "peer")).toMatchObject({
    isSelf: false,
    isHost: true,
  });
  const teammate = {
    ...host,
    userId: "peer",
    isHost: false,
    isCurrentUser: false,
  };
  expect(mapSpeakerToParticipant(teammate, "peer")).toMatchObject({
    isSelf: true,
    isHost: false,
  });
  expect(
    mapBackendUtteranceToLive({ ...turn, speaker: teammate }, "peer")
      .speakerName
  ).toBe("YOU");
});
test("speech gives an unconfirmed hint, confirmation replaces it and different remote speakers remain distinct", () => {
  const raw = makeBackendUtterance();
  const speaker = {
    ...raw.speaker,
    confidence: 0,
    name: "Speaker 1001",
    speakerId: "spk_1000",
    diarizationIndices: [1000],
  };
  const intro = {
    ...raw,
    text: "Hi. This is Sam Baker. Good morning.",
    speaker,
  };
  const hint = mapBackendUtteranceToLive(intro);
  expect(hint).toMatchObject({
    speakerName: "Speaker 1",
    nameHint: "Sam Baker",
    confidence: 0,
  });
  const other = {
    ...speaker,
    speakerId: "spk_1001",
    name: "Speaker 1002",
    diarizationIndices: [1001],
  };
  const pass = mapBackendUtteranceToLive({
    ...intro,
    text: "Sam Baker, back to you.",
    speaker: other,
  });
  expect(pass.speakerName).toBe("Speaker 2");
  expect(pass.nameHint).toBeUndefined();
  const identified = mapBackendUtteranceToLive({
    ...intro,
    speaker: { ...speaker, confidence: 1, name: "Sam Baker" },
  });
  const revised = upsertLiveUtterance([hint], identified);
  expect(revised[0]?.speakerName).toBe("Sam Baker");
  expect(revised[0]?.nameHint).toBeUndefined();
});

test("an external role permits an introduction hint and a disputed name suppresses it", () => {
  const raw = makeBackendUtterance();
  const speaker = {
    ...raw.speaker,
    confidence: 1,
    name: "Speaker 3",
    speakerId: "spk_1002",
    diarizationIndices: [1002],
  };
  const intro = { ...raw, text: "Hi, I'm Sam Baker.", speaker };
  expect(mapBackendUtteranceToLive(intro).nameHint).toBe("Sam Baker");
  const disputed = {
    ...speaker,
    name: "Unknown speaker",
    confidence: 0,
    nameDisputed: true,
  };
  expect(
    mapBackendUtteranceToLive({ ...intro, speaker: disputed }).nameHint
  ).toBeUndefined();
});

test("only real remote voices are eligible for a manual role change, including VAD teammates with a local speaker ID", () => {
  const remote = {
    ...makeBackendUtterance().speaker,
    speakerId: "spk_1",
    userId: "peer",
    type: "TEAM" as const,
    diarizationIndices: [1000, 1001],
  };
  expect(mapSpeakerToParticipant(remote, "host").remoteVoice).toBe(true);
  expect(
    mapSpeakerToParticipant(
      {
        ...remote,
        type: "EXTERNAL",
        speakerId: "spk_1002",
        userId: undefined,
        diarizationIndices: [1002],
      },
      "host"
    ).remoteVoice
  ).toBe(true);
  for (const patch of [
    { isCurrentUser: true },
    { isHost: true },
    { diarizationIndices: [] },
    { diarizationIndices: [0] },
    { diarizationIndices: [999] },
    { diarizationIndices: [1999] },
    { diarizationIndices: [1000, 1999] },
  ]) {
    expect(
      mapSpeakerToParticipant({ ...remote, ...patch }, "host").remoteVoice
    ).toBe(false);
  }
});

test("a spoken name conflict hides local labels, current transcript names and matching pending guesses", () => {
  const base = makeBackendUtterance();
  const selected = {
    ...base.speaker,
    speakerId: "spk_1001",
    diarizationIndices: [1001],
    type: "EXTERNAL" as const,
    name: "Ari Lee",
    confidence: 1,
  };
  const disputed = { ...selected, confidence: 0, nameDisputed: true };
  const participant = mapSpeakerToParticipant(disputed);
  expect(participantName(participant, "Ari Lee")).toBe("Unknown speaker");
  expect(
    mapBackendUtteranceToLive({ ...base, speaker: disputed }).speakerName
  ).toBe("Unknown speaker");
  const suggestion = (index: string) =>
    readSuggestion(
      {
        sessionId: "s",
        deepgramIndex: index,
        name: "Ari Lee",
        clientMemberId: "member",
      },
      "s"
    );
  const first = suggestion("1001");
  const other = suggestion("1002");
  if (!(first && other)) {
    throw new Error("Invalid fixture guesses");
  }
  expect(withoutConfirmed([first, other], participant)).toEqual([other]);
  expect(
    participantName(mapSpeakerToParticipant(selected), "Prior label")
  ).toBe("Ari Lee");
});
