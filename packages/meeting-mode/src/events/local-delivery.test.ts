import { afterEach, describe, expect, test } from "bun:test";
import { publishLocalEvent } from "@larity/stt/local-events";
import type { SpeakerManager } from "../transcript/speakers/manager";
import type { UtteranceFinalizer } from "../transcript/utterances/finalizer";
import { startSubscriber, stopSubscriber } from "./subscriber";

afterEach(() => stopSubscriber());

describe("embedded input delivery", () => {
  test("joins, VAD, STT and session end reach the local meeting runtime", async () => {
    const seen: string[] = [];
    const finalizer = {
      registerSpeakerIdentifier: () => seen.push("identifier"),
      process: () => {
        seen.push("stt");
        return Promise.resolve();
      },
      getRingBuffer: () => undefined,
      closeSession: () => {
        seen.push("end");
        return Promise.resolve();
      },
    } as unknown as UtteranceFinalizer;
    let active = false;
    const identifier = { exportSessionState: () => ({}) };
    const speakers = {
      getIdentifierIfExists: () => (active ? identifier : undefined),
      getIdentifier: () => {
        active = true;
        return identifier;
      },
      registerTeamMember: () => {
        seen.push("join");
      },
      handleVadSignal: () => {
        seen.push("vad");
      },
      removeSession: () => {
        active = false;
      },
    } as unknown as SpeakerManager;
    const redis = {
      get: async () => null,
      hget: async () => null,
      set: async () => "OK",
    };
    startSubscriber(
      finalizer,
      speakers,
      redis as never,
      undefined,
      undefined,
      undefined
    );
    await publishLocalEvent(
      "realtime.participant.join",
      JSON.stringify({ sessionId: "s", userId: "u", name: "A", role: "host" })
    );
    expect(speakers.getIdentifierIfExists("s")).toBeDefined();
    await publishLocalEvent(
      "realtime.vad.s",
      JSON.stringify({
        sessionId: "s",
        userId: "u",
        type: "vad_speaking",
        clientSendTs: 1,
        serverReceiveTs: 1,
      })
    );
    await publishLocalEvent(
      "meeting.stt.final.s",
      JSON.stringify({
        sessionId: "s",
        transcript: "hello",
        isFinal: true,
        diarizationIndex: 0,
        speechTimestamp: 1,
      })
    );
    expect(seen).toEqual(["join", "vad", "identifier", "stt"]);
    await publishLocalEvent(
      "realtime.participant.leave",
      JSON.stringify({ sessionId: "s", userId: "u" })
    );
    await publishLocalEvent(
      "realtime.session.end",
      JSON.stringify({ sessionId: "s", duration: 1, ts: 1 })
    );
    expect(seen).toContain("end");
    expect(speakers.getIdentifierIfExists("s")).toBeUndefined();
    stopSubscriber();
    await publishLocalEvent("realtime.session.end", "{}");
    expect(seen.filter((event) => event === "end")).toHaveLength(1);
  });
});
