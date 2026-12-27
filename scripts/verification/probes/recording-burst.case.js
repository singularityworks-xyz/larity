import { expect, mock, test } from "bun:test";
import { check } from "../check.js";

const pcm = Buffer.alloc(1024);
const commit = mock(() => Promise.resolve(true));
mock.module("@larity/db/meeting-runtime", () => ({
  recordingCheckpoint: () =>
    Promise.resolve({ state: "LIVE", mic: 0n, system: 0n }),
  recordSegment: commit,
}));
mock.module("@larity/infra/s3", () => ({
  PutObjectCommand: class {
    constructor(input) {
      this.input = input;
    }
  },
}));
const { openRecording } = await import(
  "../../../apps/realtime/src/audio/durable-recording.ts"
);
const open = (i, send, onRecorded) =>
  openRecording(
    { meetingId: String(i), orgId: "o", owner: "r", generation: 1 },
    { send },
    "bucket",
    onRecorded
  );
const tick = () => new Promise((resolve) => setImmediate(resolve));
test("a synchronized two-channel flush keeps upload and commit concurrency independent", async () => {
  const upload = Promise.withResolvers();
  const db = Promise.withResolvers();
  const saturated = Promise.withResolvers();
  const maxUploads = process.env.VERIFY_TARGET === "1" ? 24 : 8;
  let writing = 0,
    uploading = 0,
    acks = 0;
  const send = async () => {
    uploading++;
    if (uploading === maxUploads) {
      saturated.resolve();
    }
    await upload.promise;
    uploading--;
  };
  commit.mockImplementation(async () => {
    writing++;
    await db.promise;
    writing--;
    return true;
  });
  const rooms = await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      open(i, send, () => {
        acks++;
      })
    )
  );
  const drain = Promise.all(
    rooms.map((room) => {
      room.append(0, 0, pcm);
      room.append(1, 0, pcm);
      return room.flush();
    })
  );
  // Observe the first microtask separately from peak network concurrency.
  // Hold every upload until all permitted slots are busy, even when the
  // worker spreads the initial burst across several timer intervals.
  await Promise.resolve();
  const atStart = uploading;
  await saturated.promise;
  await tick();
  const inFlight = uploading;
  upload.resolve();
  await tick();
  const blocked = { writing, acks };
  db.resolve();
  await drain;
  expect(acks).toEqual(200);
  expect([uploading, writing]).toEqual([0, 0]);
  check(
    "independent upload and database bounds",
    { atStart, inFlight, ...blocked },
    { atStart: 8, inFlight: 8, writing: 8, acks: 0 },
    { atStart: 4, inFlight: 24, writing: 8, acks: 0 }
  );
});
test("a failed microphone does not release the writer while the other channel is saving", async () => {
  const upload = Promise.withResolvers();
  const acks = [];
  commit.mockImplementation(() => Promise.resolve(true));
  const room = await open(
    0,
    async ({ input }) => {
      if (input.Key.includes("/1/0/")) {
        throw new Error("mic failed");
      }
      await upload.promise;
    },
    (...ack) => acks.push(ack)
  );
  room.append(0, 0, pcm);
  room.append(1, 0, pcm);
  let released = false;
  const drain = room.flush().catch((e) => {
    released = true;
    return e.message;
  });
  await tick();
  const early = released;
  upload.resolve();
  expect(await drain).toEqual("mic failed");
  await tick();
  expect(acks).toEqual([[1, 1]]);
  check("drain other channel before release", early, true, false);
});
