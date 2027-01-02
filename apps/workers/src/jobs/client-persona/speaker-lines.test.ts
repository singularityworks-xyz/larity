import { expect, test } from "bun:test";
import { speakerLines } from "./speaker-lines";

test("persona updates require an explicit contact ID on this client's external speech", () => {
  const row = {
    clientMemberId: "m",
    type: "EXTERNAL",
    speaker: "Ari Payne",
    channel: 1,
    text: "I need a quote.",
  };
  const content = [
    row,
    { ...row, type: "TEAM" },
    { ...row, channel: 0 },
    { ...row, clientMemberId: "n" },
    { ...row, clientMemberId: undefined },
    { ...row, clientMemberId: undefined, speaker: "Ari" },
    { ...row, text: null },
    null,
    "bad",
  ];
  expect(speakerLines(content, "m")).toEqual([row]);
  expect(speakerLines(content, "missing")).toEqual([]);
  expect(speakerLines({}, "m")).toEqual([]);
});
