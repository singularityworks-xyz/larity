import { describe, expect, test } from "bun:test";
import { isFinalSttChannel, isPartialSttChannel } from "./channels";

describe("STT channel shapes", () => {
  test("patterns are disjoint: partials never look like finals", () => {
    expect(isPartialSttChannel("meeting.stt.partial.s1")).toBe(true);
    expect(isFinalSttChannel("meeting.stt.partial.s1")).toBe(false);
    expect(isFinalSttChannel("meeting.stt.final.s1")).toBe(true);
    expect(isPartialSttChannel("meeting.stt.final.s1")).toBe(false);
  });

  test("empty session segments are rejected", () => {
    expect(isFinalSttChannel("meeting.stt.final.")).toBe(false);
    expect(isPartialSttChannel("meeting.stt.partial.")).toBe(false);
    expect(isFinalSttChannel("meeting.stt.final")).toBe(false);
  });

  test("legacy channels are not accepted", () => {
    expect(isFinalSttChannel("meeting.stt.s1")).toBe(false);
  });
});
