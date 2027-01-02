import { mock } from "bun:test";
import { deepStrictEqual, strictEqual } from "node:assert/strict";
import { encodeAudio } from "@larity/contracts/audio";
import { TTL } from "@larity/db/redis/ttl";
import { check } from "../check.js";

const restored = [];
const src = `${process.cwd()}/apps/realtime/src`;
mock.module("meeting-mode", () => ({
  closingCommitments: () => [],
  closingRevisions: () => [{ utteranceId: "u", remaining: "current" }],
  releaseCommitments: () => true,
  resumeLiveAnalysis: (id) => restored.push(["resume", id]),
  abandonLiveAnalysis: () => {
    throw new Error("A stale close cannot abandon the active analysis");
  },
}));
const active = new Set();
const events = [];
const frames = [];
const records = [];
let claims = 0;
let seals = 0;
mock.module("@larity/db/redis", () => ({
  TTL,
  redis: { mget: () => [null, null], srem: () => 1 },
}));
mock.module("@larity/stt/local-events", () => ({
  publishLocalEvent: (channel) => {
    events.push(channel);
    return true;
  },
}));
mock.module("@larity/stt", () => ({
  sessionManager: {
    hasSession: (id) => active.has(id),
    createSession: (id) => active.add(id),
    reserveRemoteSpeakers: (id, count) => restored.push(["reserve", id, count]),
    connectSession: () => true,
    closeSession: (id) => active.delete(id),
    sendAudio: (_id, frame) => frames.push(frame),
  },
}));
mock.module("@larity/db/meeting-runtime", () => ({
  currentAlertContract: () => "baseline-v1",
  claimMeeting: (scope) => ({ ...scope, generation: 1 + ++claims }),
  reservedRemoteSpeakers: (lease, id) => {
    restored.push(["read", lease.meetingId, lease.generation, id]);
    return 6;
  },
  recordingCheckpoint: () => ({ mic: 0n, system: 0n, state: "LIVE" }),
  recordSegment: (_lease, segment) => records.push(segment),
  renewOwnership: () => "LIVE",
  drainMeeting: () => true,
  sealMeeting: (_lease, manifest) => {
    strictEqual(manifest.revisions?.[0]?.remaining, "current");
    return ++seals;
  },
}));
mock.module(`${src}/events/redis/subscriber.ts`, () => ({
  subscribeSession: () => Promise.resolve(),
  unsubscribeSession: () => Promise.resolve(),
}));
mock.module("@larity/infra/s3", () => ({
  getS3Config: () => ({ bucket: "fixture" }),
  PutObjectCommand: class {},
  createS3Client: () => ({
    send: () => Promise.resolve(),
    destroy: () => true,
  }),
}));
let selection;
mock.module("@larity/db/client", () => ({
  prisma: {
    meetingRuntime: {
      findMany: ({ where }) => {
        selection = where;
        return [];
      },
    },
  },
}));
const { onOpen } = await import(`${src}/transport/on-open.ts`);
const { onMessage } = await import(`${src}/transport/on-message.ts`);
const { onClose } = await import(`${src}/transport/on-close.ts`);
const { recover, admitHost, getRecording, closeRecording } = await import(
  `${src}/audio/registry.ts`
);
await recover();
deepStrictEqual(selection.AND, [
  { OR: [{ alertContract: null }, { alertContract: "baseline-v1" }] },
]);
const scope = { orgId: "o", meetingId: "m" };
const host = () => ({
  data: {
    sessionId: "s",
    orgId: "o",
    role: "host",
    userId: "h",
    connectedAt: Date.now(),
  },
  send: () => true,
  close: () => true,
});
const original = host();
strictEqual(await admitHost("s", scope), true);
const readHost = () =>
  Promise.resolve([{ userId: "h", role: "HOST", orgId: "o" }]);
onOpen(original, readHost);
const frame = encodeAudio(0, 0, 0, new Uint8Array(1024));
onMessage(original, {
  type: "audio_end",
  complete: false,
  nextSequence: [2, 0],
});
onMessage(original, frame);
onClose(original, 1006, "temporary network drop");
const replacement = host();
strictEqual(await admitHost("s", scope), true);
onOpen(replacement, readHost);
onClose(original, 1000, "stale close");
onMessage(replacement, frame);
onMessage(replacement, encodeAudio(0, 1, 32, new Uint8Array(1024)));
check("recorder", [seals, Boolean(getRecording("s"))], [0, true], [0, true]);
strictEqual(events.includes("realtime.session.end"), false);
strictEqual(claims, 1);
strictEqual(frames.length, 2);
onClose(replacement, 1000, "completed");
await closeRecording("s");
strictEqual(seals, 1);
strictEqual(records.length, 1);
strictEqual(records[0].lengthSamples, 1024);

deepStrictEqual(restored, []);
// Simulate a different live meeting after its recorder's lease expires.
strictEqual(await admitHost("next", { ...scope, meetingId: "n" }), true);
deepStrictEqual(restored, [
  ["read", "n", 3, "next"],
  ["reserve", "next", 6],
  ["resume", "next"],
]);
await closeRecording("next");
strictEqual(seals, 2);
