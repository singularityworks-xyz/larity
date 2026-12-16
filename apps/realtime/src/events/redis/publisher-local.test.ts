import { describe, expect, test } from "bun:test";
import { subscribeLocalEvents } from "@larity/stt/local-events";
import {
  publishParticipantJoin,
  publishParticipantLeave,
  publishSessionEnd,
  publishSessionStart,
  publishVadSignal,
} from "./publisher";

describe("local realtime delivery", () => {
  test("delivers input events locally while persisting VAD history", async () => {
    const received: string[] = [];
    const unsubscribe = subscribeLocalEvents((channel) => {
      received.push(channel);
    });
    const calls: string[] = [];
    const multi = {
      rpush: () => {
        calls.push("history");
        return multi;
      },
      exec: async () => [[null, 1]],
    };
    try {
      await publishSessionStart({ sessionId: "s", ts: 1 });
      await publishParticipantJoin({
        sessionId: "s",
        userId: "u",
        name: "A",
        role: "host",
        ts: 1,
      });
      await publishVadSignal(
        {
          sessionId: "s",
          userId: "u",
          type: "vad_speaking",
          clientSendTs: 1,
          serverReceiveTs: 1,
        },
        { multi: () => multi, expire: async () => 1 }
      );
      await publishParticipantLeave({ sessionId: "s", userId: "u", ts: 2 });
      await publishSessionEnd({ sessionId: "s", duration: 1, ts: 2 });
      expect(received).toEqual([
        "realtime.session.start",
        "realtime.participant.join",
        "realtime.vad.s",
        "realtime.participant.leave",
        "realtime.session.end",
      ]);
      expect(calls).toEqual(["history"]);
    } finally {
      unsubscribe();
    }
  });
});
