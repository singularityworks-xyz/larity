import { expect, test } from "bun:test";
import {
  directoryMatch,
  introduction,
  remoteIndex,
  speakerLabel,
  speakerStillAssigned,
  spokenNameEvidence,
  startsSpeakerStatement,
} from "./speakers";

const roster = [
  { id: "a", name: "Avery Lane" },
  { id: "b", name: "Avery Shah" },
  { id: "c", name: "María D’Angelo" },
  { id: "d", name: "Jo Anne Lee" },
];

test("manual voice slots can revoke an existing account assignment", () => {
  const team = { speaker: { type: "TEAM", userId: "ada" } };
  const assigned = (mappings: unknown, indices: number[] = [1000]) =>
    speakerStillAssigned(mappings, "ada", indices);
  for (const mappings of [undefined, null, {}, { 1001: "contact" }]) {
    expect(assigned(mappings)).toBe(true);
  }
  expect(assigned({ spk_1000: team })).toBe(true);
  expect(assigned({ 1000: team, spk_1000: "old" })).toBe(true);
  expect(assigned({ 1000: "contact", spk_1000: team })).toBe(false);
  expect(assigned({ 1000: team, 1001: null }, [1000, 1001])).toBe(false);
  for (const raw of [false, 0, "", "bad", []]) {
    expect(assigned(raw)).toBe(false);
  }
  for (const slot of [
    null,
    {},
    { speaker: { type: "TEAM" } },
    { ...team, clientMemberId: "contact" },
    { speaker: { type: "EXTERNAL", userId: "ada" } },
  ]) {
    expect(assigned({ 1000: slot })).toBe(false);
  }
  for (const indices of [[], [-1], [1000.1], [1999]]) {
    expect(assigned({ 1000: team }, indices)).toBe(false);
  }
});

test("explicit introductions resolve locally against this meeting's roster", () => {
  for (const [text, id] of [
    ["Hi. This is Avery Lane. Let's start.", "a"],
    ["Hello everyone, I'm Avery Shah from procurement.", "b"],
    ["My name is María D'Angelo, I lead the product team.", "c"],
    ["Good morning. I'm María.", "c"],
    ["Jo Anne Lee speaking.", "d"],
    ["My name is avery lane.", "a"],
  ]) {
    expect(directoryMatch(text ?? "", roster)?.id).toBe(id);
  }
});
test("names in handoffs, quotes, corrections, questions and collisions do not assign anyone", () => {
  for (const text of [
    "Back to you, Avery Lane.",
    "Avery Lane, can you confirm?",
    "I spoke to Avery Shah.",
    "He said, 'My name is Avery Lane.'",
    "I am not Avery Lane.",
    "I'm Avery Lane's assistant.",
    "Hi, I'm Avery.",
    "This is Avery Lane's report.",
    "I'm Avery Lane?",
    "I'm Avery Lane. Sorry, I meant Avery Shah.",
    "This is Avery Lane from the presentation.",
    "I'm María Garcia.",
    "I'm Avery Lane and I think I'm Avery Shah.",
    "I am excited to join.",
    "Hello, this is the new update.",
  ]) {
    expect(directoryMatch(text, roster)).toBeUndefined();
  }
  expect(
    directoryMatch("Hi, I'm Avery Shah.", [
      ...roster,
      { id: "duplicate", name: "Avery Shah" },
    ])
  ).toBeUndefined();
});
test("unlisted speakers can have a tentative full-name hint, never an automatic link", () => {
  expect(
    introduction("Hi. This is Taylor Kim. Today we are reviewing delivery.")
      ?.hint
  ).toBe("Taylor Kim");
  expect(introduction("My name is Mia.")?.hint).toBeUndefined();
  expect(introduction("Hi, this is Customer Support.")?.hint).toBeUndefined();
  expect(introduction("I'm Taking Notes.")?.hint).toBeUndefined();
  expect(directoryMatch("Hi, this is Taylor Kim.", roster)).toBeUndefined();
});
test("remote speaker label and persisted index stay distinct", () => {
  expect(remoteIndex("spk_1002")).toBe(1002);
  expect(remoteIndex("1002")).toBe(1002);
  expect(speakerLabel(1002)).toBe("Speaker 3");
  for (const input of [
    "spk_2",
    "1002abc",
    "1002.5",
    "-1",
    "01002",
    "1999",
    "__proto__",
    "2",
    "spk_1000_extra",
    "2001",
  ]) {
    expect(remoteIndex(input)).toBeNull();
  }
});

test("distinguishes a competing introduction from a mention, greeting or ambiguous restatement", () => {
  const name = "Avery Shah";
  expect(
    spokenNameEvidence("Hello. This is Alex. Thanks for inviting me.", name)
  ).toBe("different");
  expect(spokenNameEvidence("My name is avery lane.", name)).toBe("different");
  expect(spokenNameEvidence("Good morning. I'm Avery Shah.", name)).toBe(
    "same"
  );
  expect(
    spokenNameEvidence("My name is María D'Angelo.", "María D’Angelo")
  ).toBe("same");
  expect(spokenNameEvidence("Hello. This is Avery.", name)).toBeUndefined();
  for (const phrase of [
    "Is that Alex?",
    "Alex, over to you.",
    "The example says my name is Alex Lane.",
    "I am excited to join.",
    "Hi, I'm sorry for the noise.",
    "I'm Avery's assistant.",
    "Hello. This is the new system.",
  ]) {
    expect(spokenNameEvidence(phrase, name)).toBeUndefined();
  }
});
test("a second sentence about a role does not invalidate an introduction", () => {
  expect(
    directoryMatch("Hello, I'm Avery Lane. I'm here for the call.", roster)?.id
  ).toBe("a");
  expect(
    directoryMatch(
      "My name is Avery Lane. I am calling from the office.",
      roster
    )?.id
  ).toBe("a");
  expect(
    directoryMatch("I'm Avery Lane. I'm Avery Shah.", roster)
  ).toBeUndefined();
});

test("a direct full-name introduction anchors a roster confirmation without a greeting", () => {
  for (const text of [
    "I'm Avery Shah.",
    "I am Avery Shah from sales.",
    "I'm avery shah.",
  ]) {
    expect(directoryMatch(text, roster)?.id).toBe("b");
    expect(spokenNameEvidence(text, "Avery Shah")).toBe("same");
  }
  expect(spokenNameEvidence("I'm Avery Lane.", "Avery Shah")).toBe("different");
  for (const text of [
    "I'm Avery.",
    "I'm working on it.",
    "I am the project lead.",
    "I'm Avery Shah's colleague.",
  ]) {
    expect(spokenNameEvidence(text, "Avery Shah")).toBeUndefined();
  }
});

test("an explicit denial suspends the exact confirmed name without assigning another contact", () => {
  const confirmed = "Avery Lane";
  for (const text of [
    "I'm not Avery Lane.",
    "No, I am not Avery Lane. My name is Avery Shah.",
    "My name isn't Avery Lane.",
    "My name is not Avery Lane, it's Avery Shah.",
    "Hi, I’m not Avery Lane!",
  ]) {
    expect(directoryMatch(text, roster)).toBeUndefined();
    expect(spokenNameEvidence(text, confirmed)).toBe("different");
  }
  for (const text of [
    "I'm not Avery Shah.",
    "I am not Avery Lane's manager.",
    "I'm not Avery Lane?",
    "You said 'I'm not Avery Lane.'",
    "My name is not Avery Lane Junior.",
    "I'm not Avery.",
    "We did not invite Avery Lane.",
  ]) {
    expect(spokenNameEvidence(text, confirmed)).toBeUndefined();
  }
});
test("natural full introductions remain valid before ordinary follow-up sentences", () => {
  for (const text of [
    "My name's Avery Lane.",
    "Hello, my name’s Avery Lane.",
    "Hello, this is Avery Lane speaking.",
    "This is Avery Lane speaking.",
    "I am Avery Lane. We do not have a delivery date.",
    "My name is Avery Lane. Our next meeting is not confirmed.",
  ]) {
    expect(directoryMatch(text, roster)?.id).toBe("a");
    expect(spokenNameEvidence(text, "Avery Shah")).toBe("different");
  }
  for (const text of [
    "My name's Avery Lane. Actually, I'm Avery Shah.",
    "I'm Avery Lane. Not Avery Shah.",
    "My name's Avery Lane, not Avery Shah.",
    "Avery Lane speaking?",
    "This is Avery Lane.",
  ]) {
    expect(directoryMatch(text, roster)).toBeUndefined();
  }
});

test("ordinary negation does not split a continuing turn", () => {
  expect(startsSpeakerStatement("I am not sure.")).toBe(false);
  expect(startsSpeakerStatement("My name isn't Avery Lane.")).toBe(true);
  expect(startsSpeakerStatement("I'm not Avery Lane?")).toBe(false);
});

test("asking who is on the call cannot suggest, dispute or restore a name", () => {
  for (const text of [
    "Hello, this is Avery Lane, right?",
    "Hi, this is Avery Lane from procurement?",
    "Avery Lane speaking, correct?",
    "Hello, this is Avery Lane, am I right?",
    "Hi, this is Avery Lane from the US, right?",
    "Hello, this is Avery Lane, the person who called me, correct?",
    "Hi. This is Avery Lane, isn't it? Thank you.",
  ]) {
    expect(introduction(text)).toBeUndefined();
    expect(directoryMatch(text, roster)).toBeUndefined();
    expect(spokenNameEvidence(text, "Avery Lane")).toBeUndefined();
    expect(spokenNameEvidence(text, "Avery Shah")).toBeUndefined();
    expect(startsSpeakerStatement(text)).toBeFalse();
  }
});

test("introducing other people cannot select the first person as this speaker", () => {
  for (const text of [
    "Hi, this is Avery Lane and Jo Anne Lee.",
    "Hello, this is Avery Lane, our new director.",
    "Hi, this is Avery Lane, my colleague.",
    "Hi, this is Avery Lane, who will present today.",
    "Hi, this is Avery Lane and María D’Angelo speaking.",
  ]) {
    expect(introduction(text)).toBeUndefined();
    expect(directoryMatch(text, roster)).toBeUndefined();
    expect(spokenNameEvidence(text, "Avery Lane")).toBeUndefined();
  }
});

test("clear self-identification survives a follow-up question or introduction of the next topic", () => {
  for (const text of [
    "Hello, this is Avery Lane. Can everyone hear me?",
    "Avery Lane speaking. Who's on the line?",
    "Hi, this is Avery Lane and I'll present today.",
    "Hello, I'm Avery Lane, can you hear me?",
    "Hi, this is Avery Lane, can you hear me?",
    "My name is Avery Lane, and I lead procurement.",
  ]) {
    expect(directoryMatch(text, roster)?.id).toBe("a");
    expect(spokenNameEvidence(text, "Avery Lane")).toBe("same");
  }
});
