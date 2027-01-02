import { deepStrictEqual, strictEqual } from "node:assert/strict";
import { encodeAudio } from "@larity/contracts/audio";
import { serve, sleep } from "bun";
import { AudioStreamingClient } from "../../apps/desktop/src/features/meetings/live/capture/audio-streaming.ts";

const received = [];
const expected = [];
const server = serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, instance) {
    if (!instance.upgrade(request)) {
      return new Response(null, { status: 400 });
    }
  },
  websocket: {
    open(socket) {
      socket.send(
        JSON.stringify({ type: "audio_ready", nextSequence: [0, 0] })
      );
    },
    message(_ws, data) {
      if (typeof data !== "string") {
        received.push(Buffer.from(data));
      }
    },
  },
});
const client = new AudioStreamingClient({
  wsBaseUrl: `ws://127.0.0.1:${server.port}`,
});
try {
  client.connect("fixture");
  const start = Date.now();
  for (let i = 0; i < 40; i++) {
    const ts = start + i * 32;
    await sleep(Math.max(0, ts - Date.now()));
    for (const tag of [0, 1]) {
      const samples = Buffer.alloc(1024);
      // Host alone, overlapping voices, system alone, silence, interruption.
      const active = tag === 0 ? i < 16 || i >= 35 : i >= 10 && i < 30;
      if (active) {
        for (let j = 0; j < 512; j++) {
          samples.writeInt16LE(
            Math.round(9000 * Math.sin((i * 512 + j) * (tag ? 0.15 : 0.08))),
            2 * j
          );
        }
      }
      expected.push(Buffer.from(encodeAudio(tag, i, ts, samples)));
      client.handleRawAudioFrame({ tag, ts, samples }, "fixture");
    }
  }
  for (let i = 0; i < 100 && received.length < expected.length; i++) {
    await sleep(10);
  }
  strictEqual(received.length, 80);
  deepStrictEqual(received, expected);
  console.log("Verified 80 ordered frames on both channels over loopback");
} finally {
  client.disconnect();
  server.stop(true);
}
