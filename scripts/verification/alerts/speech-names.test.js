import { expect, test } from "bun:test";
import { trackNames } from "./speech-names";

const member = { id: "abc", name: "Ada Smith" };
const wrong = { id: "def", name: "Bo White" };
const roster = [member, wrong];
const viewers = new Map([
  ["speaker", "a"],
  ["teammate", "b"],
]);
const guess = {
  type: "SPEAKER_IDENTITY_GUESSED",
  payload: {
    sessionId: "s",
    deepgramIndex: "1003",
    name: member.name,
    clientMemberId: member.id,
  },
};
const turn = (id, name, confidence) => ({
  sessionId: "s",
  utteranceId: id,
  speaker: {
    type: "EXTERNAL",
    speakerId: "spk_1003",
    diarizationIndices: [1003],
    confidence,
    name,
  },
});
const result = (probe) =>
  probe.score({
    mappings: new Map([
      [1003, { clientMemberId: "abc", speaker: { name: member.name } }],
    ]),
    screens: [...viewers.values()].map((viewer) => ({
      viewer,
      speakers: [member.name],
    })),
  });
test("a real confirmation must reach the old and next utterance on both screens and survive a fresh mapping lookup", async () => {
  const requests = [];
  const probe = trackNames({
    roster,
    expected: [member.name],
    viewers,
    confirm: (...args) => {
      requests.push(args);
      return Promise.resolve();
    },
  });
  for (const who of viewers.keys()) {
    probe.record(turn("1", "Speaker 4", 0), who, "s");
    probe.record(guess, who, "s");
  }
  await probe.settled();
  expect(requests).toEqual([["s", "1003", "abc", "a"]]);
  expect(result(probe).deliveryPassed).toBe(false);
  for (const who of viewers.keys()) {
    probe.record(turn("1", member.name, 1), who, "s");
    probe.record(turn("2", member.name, 1), who, "s");
  }
  const score = result(probe);
  expect(score.deliveryPassed).toBe(true);
  expect(JSON.stringify(score)).not.toContain(member.name);
  expect(probe.score({ mappings: new Map(), screens: [] }).deliveryPassed).toBe(
    false
  );
  probe.record(guess, "speaker", "s");
  expect(requests).toHaveLength(1);
  expect(result(probe).deliveryPassed).toBe(false);
});
test("never confirm a handoff, unexpected contact, wrong session or mismatched ID", async () => {
  let calls = 0;
  const probe = trackNames({
    roster,
    expected: [member.name],
    viewers,
    confirm: () => {
      calls++;
      return Promise.resolve();
    },
  });
  for (const patch of [
    { sessionId: "elsewhere" },
    { name: wrong.name },
    { clientMemberId: wrong.id },
    { deepgramIndex: "1999" },
    { name: wrong.name, clientMemberId: wrong.id },
  ]) {
    probe.record(
      { ...guess, payload: { ...guess.payload, ...patch } },
      "speaker",
      "s"
    );
  }
  await probe.settled();
  expect(calls).toBe(0);
  expect(result(probe)).toMatchObject({ deliveryPassed: false, unexpected: 5 });
});
