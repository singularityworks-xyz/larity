import { expect, test } from "bun:test";
import { personalReceipts, replayRecordings } from "./capacity-checks.js";
import { checkReceipts } from "./transport-evidence.js";

function fixture(count = 3, frames = 260, batch = 128) {
  const rows = [];
  const objects = new Map();
  const active = Array.from({ length: count }, (_, ordinal) => ({
    meetingId: String(ordinal),
    ordinal,
  }));
  for (const { meetingId, ordinal } of active) {
    for (const channel of [0, 1]) {
      for (let start = 0; start < frames; start += batch) {
        const pcm = Buffer.alloc(1024 * Math.min(batch, frames - start), 7);
        for (let i = 0; i < pcm.length / 1024; i++) {
          pcm.writeUInt32LE(start + i, i * 1024);
          pcm[i * 1024 + 4] = ordinal;
          pcm[i * 1024 + 5] = channel;
        }
        const objectKey = [meetingId, channel, start].join("/");
        objects.set(objectKey, pcm);
        rows.push({
          meetingId,
          channel,
          offsetSamples: BigInt(start * 512),
          lengthSamples: pcm.length / 2,
          objectKey,
          gapReason: null,
        });
      }
    }
  }
  let inflight = 0;
  const stats = { peak: 0, pages: 0, reads: 0 };
  const segments = {
    findMany({ where, take, orderBy }) {
      stats.pages++;
      expect(take).toBeLessThanOrEqual(128);
      expect(orderBy).toEqual({ offsetSamples: "asc" });
      return rows
        .filter(
          (r) =>
            r.meetingId === where.meetingId &&
            r.channel === where.channel &&
            r.offsetSamples >= where.offsetSamples.gte
        )
        .slice(0, take);
    },
  };
  const store = {
    async send({ input }, options) {
      const pcm = objects.get(input.Key);
      if (!pcm) {
        throw new Error("Missing object");
      }
      expect(options.abortSignal.aborted).toBe(false);
      stats.reads++;
      stats.peak = Math.max(stats.peak, ++inflight);
      await Promise.resolve();
      inflight--;
      return {
        ContentLength: pcm.length,
        Body: { transformToByteArray: () => pcm },
      };
    },
  };
  const replay = () =>
    replayRecordings({
      active,
      frames,
      segments,
      store,
      expectedCount: rows.length,
    });
  return { replay, rows, objects, stats };
}

test("replay reads every byte of both channels in bounded pages and batches", async () => {
  const { replay, stats } = fixture(1, 130, 1);
  const result = await replay();
  expect(result).toMatchObject({ objects: 260, bytes: 260 * 1024 });
  expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
  expect(result.cpuMs).toBeGreaterThanOrEqual(0);
  expect(result.peakRss).toBeGreaterThan(0);
  expect(stats.pages).toBe(4);
  expect(stats.reads).toBe(260);
  expect(stats.peak).toBeGreaterThan(1);
  expect(stats.peak).toBeLessThanOrEqual(16);
});

test("replay requires all interior objects and catches corruption beyond the frame header", async () => {
  const missing = fixture();
  missing.objects.delete("1/1/128");
  await expect(missing.replay()).rejects.toThrow("Missing object");
  const broken = fixture();
  broken.objects.get("0/0/256")[4095] = 8;
  await expect(broken.replay()).rejects.toThrow("PCM mismatch");
  const swapped = fixture();
  swapped.objects.set("1/0/128", swapped.objects.get("2/1/128"));
  await expect(swapped.replay()).rejects.toThrow("PCM mismatch");
});

test("a correct total cannot hide gaps, wrong offsets, missing tails or extra segments", async () => {
  for (const mutate of [
    (rows) => {
      rows[1].gapReason = "capture";
    },
    (rows) => {
      rows[1].offsetSamples += 512n;
    },
    (rows) => {
      rows[1].lengthSamples--;
    },
    (rows) => {
      rows.pop();
    },
    (rows) => {
      rows.push({ ...rows[0], channel: 3 });
    },
  ]) {
    const f = fixture();
    mutate(f.rows);
    await expect(f.replay()).rejects.toThrow();
  }
});

const healthy = {
  receipts: 100,
  receiptFailures: 0,
  receiptTimeouts: 0,
  retryPackets: 0,
  skippedReceipt: false,
  delayedChecks: 0,
  withheld: 0,
  timeouts: 0,
};
test("capacity rejects authorization outages and all unplanned retry packets", () => {
  checkReceipts(healthy, 100, false);
  for (const key of [
    "delayedChecks",
    "withheld",
    "timeouts",
    "receiptFailures",
  ]) {
    expect(() => checkReceipts({ ...healthy, [key]: 1 }, 100, false)).toThrow();
  }
  const retried = { ...healthy, receiptTimeouts: 1, retryPackets: 1 };
  expect(() => checkReceipts(retried, 100, false)).toThrow();
  const forced = { ...retried, skippedReceipt: true };
  checkReceipts(forced, 100, true);
  expect(() =>
    checkReceipts({ ...forced, receiptTimeouts: 2, retryPackets: 2 }, 100, true)
  ).toThrow();
  expect(() => checkReceipts(forced, 101, true)).toThrow();
});

function deliveries(drop = false) {
  const tracker = personalReceipts(drop);
  const room = {
    id: "meeting",
    received: 0,
    pending: new Map([
      ["first", { userId: "alice", at: 1 }],
      ["second", { userId: "bob", at: 2 }],
    ]),
  };
  function send(id, viewer, overrides = {}) {
    return tracker.receive(
      room,
      {
        id,
        sessionId: room.id,
        routing: "personal",
        targetUserId: viewer,
        speaker: { userId: viewer },
        deliveryId: crypto.randomUUID(),
        ...overrides,
      },
      viewer
    );
  }
  return { tracker, room, send };
}

test("personal capacity checks use the planned recipient, independent of message metadata and cross-socket order", () => {
  const { send, room } = deliveries();
  expect(send("first", "bob")).toBeUndefined();
  expect(
    send("first", "alice", { speaker: { userId: "bob" } })
  ).toBeUndefined();
  expect(send("second", "bob")).toEqual({ ack: true, at: 2 });
  expect(send("first", "alice")).toEqual({ ack: true, at: 1 });
  expect(send("first", "alice")).toBeUndefined();
  expect(room.received).toBe(2);
  expect(room.pending.size).toBe(0);
});

test("only a fresh nonce on the exact skipped warning can satisfy the forced retry", () => {
  const { tracker, room, send } = deliveries(true);
  const deliveryId = crypto.randomUUID();
  expect(send("first", "alice", { deliveryId })).toEqual({ ack: false, at: 1 });
  expect(send("second", "bob")).toEqual({ ack: true, at: 2 });
  expect(send("second", "bob")).toBeUndefined();
  expect(send("first", "alice", { deliveryId })).toBeUndefined();
  expect(send("first", "alice", { title: "changed" })).toBeUndefined();
  expect(send("first", "bob")).toBeUndefined();
  expect(send("first", "alice", { sessionId: "other" })).toBeUndefined();
  expect(tracker.metrics()).toEqual({ skippedReceipt: true, retryPackets: 0 });
  expect(send("first", "alice")).toEqual({ ack: true });
  expect(send("first", "alice")).toBeUndefined();
  expect(tracker.metrics()).toEqual({ skippedReceipt: true, retryPackets: 1 });
  expect(room.received).toBe(2);
  expect(room.pending.size).toBe(0);
});
