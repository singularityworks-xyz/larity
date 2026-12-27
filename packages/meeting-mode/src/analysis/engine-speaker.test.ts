import { expect, test } from "bun:test";
import { SpeakerIdentifier } from "../transcript/speakers/identifier";
import { analysis, fixture, utterance } from "./engine-live.fixture";

test("an external role alone still allows one spoken directory suggestion without assigning a name", async () => {
  const f = fixture({
    analyze: async () => ({ ...analysis(), response: null }),
  });
  const identifier = new SpeakerIdentifier("live-test");
  identifier.changeParticipantRole("spk_1002", "EXTERNAL");
  const speaker = identifier.identifySpeakerForFinal(1002, 1234);
  expect(speaker).toMatchObject({
    confidence: 1,
    type: "EXTERNAL",
    name: "Speaker 3",
  });
  await f.engine.evaluateUtterance({
    ...utterance(1, "Hi, I'm Grace."),
    channel: 1,
    speaker: { ...speaker, name: "Another Contact" },
  });
  expect(f.suggestions).toEqual([]);
  await f.engine.evaluateUtterance({
    ...utterance(2, "My name is Grace."),
    channel: 1,
    speaker,
  });
  expect(f.suggestions).toEqual([["live-test", "1002", "client-1", "Grace"]]);
  expect(identifier.getSpeakerMapping(1002)?.clientMemberId).toBeUndefined();
  f.engine.closeAll();
});
