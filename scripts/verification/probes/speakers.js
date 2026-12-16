import { mock } from "bun:test";
import { resolveSync as bunResolveSync, sleep as bunSleep } from "bun";
import { check } from "../check.js";

const root = process.cwd();
const dir = `${root}/packages/stt/src/deepgram/`;
const published = [];
const { subscribeLocalEvents } = await import("@larity/stt/local-events");
subscribeLocalEvents((_channel, message) => {
  published.push(JSON.parse(message));
});
const handlers = new Map();
mock.module(`${dir}client.ts`, () => ({
  getDeepgramClient: () => ({
    listen: {
      v1: {
        connect: async () => ({
          on: (event, handler) => handlers.set(event, handler),
          connect: () => handlers.get("open")(),
          waitForOpen: () => Promise.resolve(),
          close() {
            /* fixture */
          },
          sendMedia() {
            /* fixture */
          },
        }),
      },
    },
  }),
}));
mock.module(bunResolveSync("@larity/db/redis", root), () => ({
  publishSystemEvent: () => Promise.resolve(),
  redis: { publish: async (_, m) => published.push(JSON.parse(m)) },
}));
const { DeepgramConnection } = await import(`${dir}streaming/connection.ts`);
const connection = new DeepgramConnection("test", 1);
connection.setAudioStreamStart(Date.now());
connection.preconnect();
await bunSleep(5);
const words = [
  { word: "Proceed", start: 0, end: 0.25, speaker: 0 },
  { word: "Stop", start: 0.3, end: 0.6, speaker: 1 },
];
handlers.get("message")({
  type: "Results",
  start: 0,
  duration: 0.6,
  is_final: true,
  speech_final: true,
  channel: {
    alternatives: [{ transcript: "Proceed. Stop.", confidence: 0.99, words }],
  },
});
await bunSleep(5);
console.log(
  "provided turns:",
  words.map((w) => [w.speaker, w.word]),
  "emitted:",
  published.map((r) => [r.diarizationIndex, r.transcript])
);
await connection.close();
check(
  "speakers",
  published.map((r) => r.diarizationIndex),
  [1000, 1001],
  [1000, 1001]
);
