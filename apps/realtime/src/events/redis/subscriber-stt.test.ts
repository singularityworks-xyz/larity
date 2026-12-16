import { describe, expect, test } from "bun:test";
import { parseSttEnvelope } from "./stt-forwarding";

describe("parseSttEnvelope", () => {
  test("parses new final channels", () => {
    expect(parseSttEnvelope("meeting.stt.final.s1")).toEqual({
      sessionId: "s1",
      type: "stt_final",
    });
  });

  test("parses partial channels", () => {
    expect(parseSttEnvelope("meeting.stt.partial.s1")).toEqual({
      sessionId: "s1",
      type: "stt_partial",
    });
  });

  test("rejects legacy STT channels", () => {
    expect(parseSttEnvelope("meeting.stt.s1")).toBeNull();
  });

  test("rejects non-STT and malformed channels", () => {
    expect(parseSttEnvelope("meeting.utterance.s1")).toBeNull();
    expect(parseSttEnvelope("meeting.stt.")).toBeNull();
    expect(parseSttEnvelope("meeting.stt.partial.")).toBeNull();
    expect(parseSttEnvelope("meeting.stt.final.")).toBeNull();
    expect(parseSttEnvelope("meeting.stt.final")).toBeNull();
    expect(parseSttEnvelope("meeting.stt.partial")).toBeNull();
    expect(parseSttEnvelope("other.stt.final.s1")).toBeNull();
  });
});
