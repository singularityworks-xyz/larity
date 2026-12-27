import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { frameBytes, frameSamples } from "@larity/contracts/audio";
import { GetObjectCommand } from "@larity/infra/s3";

export function checkReceipts(checks, expected, dropFirstAck) {
  for (const key of [
    "receiptFailures",
    "delayedChecks",
    "withheld",
    "timeouts",
  ]) {
    assert.equal(checks[key], 0, key);
  }
  assert.equal(checks.receipts, expected);
  assert.equal(checks.skippedReceipt, dropFirstAck);
  const retries = dropFirstAck ? 1 : 0;
  assert.equal(checks.receiptTimeouts, retries, "Unexpected receipt timeout");
  assert.equal(checks.retryPackets, retries, "Unexpected receipt retry");
}

// The first burst goes to different sockets, so arrival order across viewers
// is arbitrary. Only the one deliberately skipped packet can be retried.
export function personalReceipts(dropFirstAck) {
  let skipped;
  let retryPackets = 0;
  return {
    metrics: () => ({
      skippedReceipt: !!skipped || retryPackets === 1,
      retryPackets,
    }),
    receive(room, data, viewer) {
      if (
        data.sessionId !== room.id ||
        data.routing !== "personal" ||
        data.targetUserId !== viewer ||
        data.speaker?.userId !== viewer
      ) {
        return;
      }
      if (skipped && skipped.id === data.id) {
        const { deliveryId: priorId, ...priorBody } = skipped;
        const { deliveryId, ...body } = data;
        if (deliveryId === priorId || !isDeepStrictEqual(body, priorBody)) {
          return;
        }
        skipped = undefined;
        retryPackets++;
        return { ack: true };
      }
      const expected = room.pending.get(data.id);
      if (!expected || expected.userId !== viewer) {
        return;
      }
      room.pending.delete(data.id);
      room.received++;
      const ack = !(dropFirstAck && !skipped && !retryPackets);
      if (!ack) {
        skipped = data;
      }
      return { ack, at: expected.at };
    },
  };
}

const pageSize = 128;
const concurrency = 16;
const getTimeoutMs = 10_000;

async function compareObject(store, row, ordinal, channel) {
  const response = await store.send(
    new GetObjectCommand({ Bucket: "verification", Key: row.objectKey }),
    { abortSignal: AbortSignal.timeout(getTimeoutMs) }
  );
  const length = row.lengthSamples * 2;
  assert.equal(response.ContentLength, length);
  const bytes = await response.Body.transformToByteArray();
  const expected = Buffer.alloc(length, 7);
  const first = Number(row.offsetSamples) / frameSamples;
  for (let i = 0; i < length; i += frameBytes) {
    expected.writeUInt32LE(first + i / frameBytes, i);
    expected[i + 4] = ordinal;
    expected[i + 5] = channel;
  }
  assert(
    expected.equals(bytes),
    `PCM mismatch: room ${ordinal} channel ${channel} frame ${first}`
  );
}

// The fixture uses a fresh, sealed DB. Walk the recording primary key instead
// of retaining a second copy of four hours of audio or all object keys.
async function replayChannel(context, room, channel, report) {
  const { frames, store, segments } = context;
  const end = frames * frameSamples;
  let offset = 0;
  while (offset < end) {
    const rows = await segments.findMany({
      where: {
        meetingId: room.meetingId,
        channel,
        offsetSamples: { gte: BigInt(offset) },
      },
      orderBy: { offsetSamples: "asc" },
      select: {
        offsetSamples: true,
        lengthSamples: true,
        objectKey: true,
        gapReason: true,
      },
      take: pageSize,
    });
    assert(rows.length, "Missing recorded tail");
    for (const row of rows) {
      assert(
        row.objectKey && row.gapReason === null,
        "Unexpected recording gap"
      );
      assert.equal(
        row.offsetSamples,
        BigInt(offset),
        "Non-contiguous recording"
      );
      assert(
        row.lengthSamples > 0 &&
          row.lengthSamples <= 128 * frameSamples &&
          row.lengthSamples % frameSamples === 0
      );
      offset += row.lengthSamples;
      assert(offset <= end, "Extra audio beyond final cursor");
    }
    for (let i = 0; i < rows.length; i += concurrency) {
      const results = await Promise.allSettled(
        rows
          .slice(i, i + concurrency)
          .map((row) => compareObject(store, row, room.ordinal, channel))
      );
      const failure = results.find((item) => item.status === "rejected");
      if (failure) {
        throw failure.reason;
      }
    }
    report.objects += rows.length;
    report.peakRss = Math.max(report.peakRss, process.memoryUsage.rss());
  }
  report.bytes += offset * 2;
}

export async function replayRecordings(context) {
  const started = performance.now();
  const cpu = process.cpuUsage();
  const startRss = process.memoryUsage.rss();
  const report = { objects: 0, bytes: 0, startRss, peakRss: startRss };
  let progress = started;
  for (const room of context.active) {
    for (const channel of [0, 1]) {
      await replayChannel(context, room, channel, report);
      if (performance.now() - progress >= 30_000) {
        progress = performance.now();
        console.error(
          JSON.stringify({
            phase: "replay",
            elapsedMs: Math.ceil(progress - started),
            ...report,
          })
        );
      }
    }
  }
  assert.equal(
    report.objects,
    context.expectedCount,
    "Unexpected segment count"
  );
  const used = process.cpuUsage(cpu);
  return {
    ...report,
    concurrency,
    getTimeoutMs,
    cpuMs: Math.ceil((used.user + used.system) / 1000),
    elapsedMs: Math.ceil(performance.now() - started),
  };
}
