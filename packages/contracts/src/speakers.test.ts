import { expect, test } from "bun:test";
import {
  directoryMatch,
  introduction,
  remoteIndex,
  speakerLabel,
  spokenNameEvidence,
} from "./speakers";

const roster = [
  { id: "a", name: "Avery Lane" },
  { id: "b", name: "Avery Shah" },
  { id: "c", name: "María D’Angelo" },
  { id: "d", name: "Jo Anne Lee" },
];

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
