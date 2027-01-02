import { strictEqual } from "node:assert/strict";
import { sleep as bunSleep } from "bun";
import { check } from "../check.js";

const { AudioStreamingClient } = await import(
  `${process.cwd()}/apps/desktop/src/features/meetings/live/capture/audio-streaming.ts`
);
const t = Date.now(),
  sent = [];
let socket;
globalThis.WebSocket = class {
  static OPEN = 1;
  static CLOSED = 3;
  static CONNECTING = 0;
  static CLOSING = 2;
  readyState = 1;
  bufferedAmount = 0;
  constructor() {
    socket = this;
    queueMicrotask(() => this.onopen?.());
  }
  send(data) {
    sent.push(data);
  }
  close() {
    /* fixture */
  }
};
const client = new AudioStreamingClient({ wsBaseUrl: "ws://example.invalid" });
client.connect("meeting");
await bunSleep(0);
socket.onmessage({
  data: JSON.stringify({ type: "audio_ready", nextSequence: [0, 0] }),
});
const send = (i) =>
  client.handleRawAudioFrame(
    { tag: 0, ts: t + i * 32, samples: new Uint8Array(1024) },
    "meeting"
  );
send(0);
socket.bufferedAmount = 70_000;
for (let i = 1; i <= 32; i++) {
  send(i);
}
socket.bufferedAmount = 0;
send(33);
client.disconnect();
const control = sent
  .filter((x) => typeof x === "string")
  .map((x) => JSON.parse(x).type);
const dropped = client.getMetrics().framesDropped;
const binaryFrames = sent.length - control.length;
check(
  "gap",
  binaryFrames + dropped === 34 &&
    (dropped === 0 || control.includes("audio_gap")),
  true,
  true
);
strictEqual(binaryFrames, 34);
strictEqual(dropped, 0);
