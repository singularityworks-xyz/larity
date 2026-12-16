import { expect, test } from "bun:test";
import { subscribeLocalEvents } from "@larity/stt/local-events";
import { publishVadSignal } from "./publisher";

for (const type of ["vad_speaking", "vad_silence"] as const) {
  test(`forwards ${type} with timing and participant identity`, async () => {
    const signal = {
      type,
      sessionId: "s",
      userId: "u",
      clientSendTs: 1,
      serverReceiveTs: 2,
    };
    const received: unknown[] = [];
    const stop = subscribeLocalEvents((channel, data) => {
      received.push([channel, JSON.parse(data)]);
    });
    try {
      await publishVadSignal(signal);
      expect(received).toEqual([["realtime.vad.s", signal]]);
    } finally {
      stop();
    }
  });
}
