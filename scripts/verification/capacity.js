import assert from "node:assert/strict";
import { alertAcknowledgement } from "@larity/contracts/alerts";
import { encodeAudio } from "@larity/contracts/audio";
import { prisma } from "@larity/db";
import {
  MeetingCapacityError,
  reserveMeeting,
} from "@larity/db/meeting-runtime";
import { redis, redisKeys } from "@larity/db/redis";
import { createS3Client, GetObjectCommand } from "@larity/infra/s3";
import { sessionManager } from "@larity/stt";
import { subscribeLocalEvents } from "@larity/stt/local-events";
import { getMetricsSnapshot } from "@larity/stt/metrics";
import { sleep } from "bun";
import { AlertPublisher } from "meeting-mode";
import {
  closeRecording,
  startRecovery,
} from "../../apps/realtime/src/audio/registry";
import { publishGroupedAlert } from "../../apps/realtime/src/events/redis/meeting-forwarding";
import {
  startSubscriber,
  subscribeSession,
} from "../../apps/realtime/src/events/redis/subscriber";
import { startServer } from "../../apps/realtime/src/server";
import { getConnection } from "../../apps/realtime/src/sessions/session";
import { createAlert } from "../../packages/meeting-mode/src/alerts/types";

const grouped = process.env.LIVE_ALERT_MODE === "grouped";
const dropFirstAck = process.env.DROP_FIRST_ALERT_ACK === "1";
assert(!dropFirstAck || grouped);
let skippedReceipt = false;
let retryPackets = 0;
const transport = grouped ? { publish: publishGroupedAlert } : redis;
const meetings = Number(process.env.MAX_CONNECTIONS);
const seconds = Number(process.env.SECONDS_TO_RUN ?? 16);
assert(Number.isInteger(meetings) && meetings >= 1 && meetings <= 100);
assert(Number.isInteger(seconds) && seconds >= 5 && seconds <= 14_400);
for (const key of ["DATABASE_URL", "REDIS_URL", "S3_ENDPOINT"]) {
  assert.equal(new URL(process.env[key]).hostname, "127.0.0.1");
}
assert.equal(new URL(process.env.DATABASE_URL).password, "fixture");
assert.equal(process.env.REALTIME_PORT, "0");
const frames = Math.floor((seconds * 1000) / 32);
const people = 15;
const rooms = new Map();
const peers = [];
let failures = 0;
let deliveries = 0;
let peakRss = 0;
let maxLag = 0;
const latencies = new Uint32Array(10_002);
const org = await prisma.org.create({
  data: { name: "capacity", slug: crypto.randomUUID() },
});
const client = await prisma.client.create({
  data: { name: "capacity", orgId: org.id, slug: "capacity" },
});
async function reserve() {
  const id = crypto.randomUUID();
  const users = Array.from({ length: people }, () => crypto.randomUUID());
  await prisma.user.createMany({
    data: users.map((user) => ({
      id: user,
      name: "fixture",
      email: `${user}@example.invalid`,
      orgId: org.id,
    })),
  });
  const meeting = await prisma.meeting.create({
    data: {
      title: "capacity",
      clientId: client.id,
      participants: {
        create: users.map((userId, index) => ({
          userId,
          role: index ? "PARTICIPANT" : "HOST",
        })),
      },
    },
  });
  assert(
    await reserveMeeting({ meetingId: meeting.id, orgId: org.id }, users[0], id)
  );
  const room = {
    id,
    ordinal: rooms.size,
    meetingId: meeting.id,
    shared: new Array(people).fill(0),
    publisher: new AlertPublisher({ redis: transport, sessionId: id }),
    pending: new Map(),
    users,
    sockets: [],
    acks: [0, 0],
    speech: [0, 0],
    vad: new Map(),
    sent: 0,
    received: 0,
  };
  rooms.set(id, room);
  return room;
}

sessionManager.connectSession = () => true;
sessionManager.sendAudio = (id, bytes, seq) => {
  const room = rooms.get(id);
  const channel = bytes[0];
  if (
    bytes.length !== 1025 ||
    room.speech[channel] !== seq ||
    bytes.readUInt32LE(1) !== seq ||
    bytes[5] !== room.ordinal ||
    bytes[6] !== channel
  ) {
    failures++;
  }
  room.speech[channel]++;
};
subscribeLocalEvents((channel, message) => {
  if (!channel.startsWith("realtime.vad.")) {
    return;
  }
  const { sessionId, userId } = JSON.parse(message);
  const room = rooms.get(sessionId);
  room.vad.set(userId, (room.vad.get(userId) ?? 0) + 1);
});
await startSubscriber();
const server = await startServer();
async function grant(room, index) {
  const userId = room.users[index];
  const role = index === 0 ? "host" : "participant";
  const ticket = crypto.randomUUID();
  await redis.set(
    redisKeys.socketTicket(ticket),
    JSON.stringify({ sessionId: room.id, userId, role }),
    "EX",
    seconds + 300
  );
  const query = new URLSearchParams({
    sessionId: room.id,
    userId,
    role,
    ticket,
  });
  return `127.0.0.1:${server.server.port}/?${query}`;
}
async function connect(room, index, url) {
  const userId = room.users[index];
  const ws = new WebSocket(`ws://${url ?? (await grant(room, index))}`);
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("upgrade timeout")),
      10_000
    );
    ws.onopen = () => {
      clearTimeout(timeout);
      resolve();
    };
    ws.onerror = () => {
      clearTimeout(timeout);
      reject(new Error("upgrade rejected"));
    };
  });
  ws.onclose = () => {
    failures++;
  };
  const recent = new Map();
  ws.onmessage = (e) => {
    const data = JSON.parse(e.data);
    if (data.type === "audio_recorded") {
      if (index !== 0 || data.nextSequence <= room.acks[data.channel]) {
        failures++;
      }
      room.acks[data.channel] = data.nextSequence;
    }
    if (data.type !== "alert") {
      return;
    }
    receiveAlert(data, room, index, userId, ws, recent);
  };
  room.sockets[index] = ws;
  peers.push(ws);
}
// This fixture advances one round after all ACKs. A viewer can receive one
// personal and one shared item per round. Only an identical packet with a
// new transport nonce may be retried. Any extra delivery still fails.
function isRetry(data, recent) {
  const previous = recent.get(data.routing);
  if (previous?.id !== data.id) {
    recent.set(data.routing, data);
    return false;
  }
  const { deliveryId: priorId, ...priorBody } = previous;
  const { deliveryId, ...body } = data;
  assert.notEqual(deliveryId, priorId);
  assert.deepEqual(body, priorBody);
  recent.delete(data.routing);
  retryPackets++;
  return true;
}
function receiveAlert(data, room, index, userId, ws, recent) {
  if (data.sessionId !== room.id) {
    failures++;
    return;
  }
  const receipt = alertAcknowledgement(data);
  if (grouped !== !!receipt) {
    failures++;
    return;
  }
  if (receipt && isRetry(data, recent)) {
    ws.send(JSON.stringify(receipt));
    return;
  }
  if (data.routing === "shared") {
    if (
      data.id !== `shared:${room.id}:${room.shared[index]++}` ||
      data.targetUserId
    ) {
      failures++;
    } else if (receipt) {
      ws.send(JSON.stringify(receipt));
    }
    return;
  }
  const at = room.pending.get(data.id);
  if (
    data.routing !== "personal" ||
    data.targetUserId !== userId ||
    data.speaker.userId !== userId ||
    data.id !== `personal:${room.id}:${room.received++}` ||
    at === undefined
  ) {
    failures++;
    return;
  }
  if (receipt) {
    if (dropFirstAck && !skippedReceipt) {
      skippedReceipt = true;
    } else {
      ws.send(JSON.stringify(receipt));
    }
  }
  room.pending.delete(data.id);
  latencies[Math.min(10_001, Math.ceil(performance.now() - at))]++;
  deliveries++;
}
async function waitFor(done) {
  const deadline = performance.now() + 3000;
  while (!done()) {
    assert(
      performance.now() < deadline,
      "delivery or durability deadline exceeded"
    );
    await sleep(25);
  }
}
function percentile(fraction) {
  let total = 0;
  for (const [ms, count] of latencies.entries()) {
    total += count;
    if (total >= deliveries * fraction) {
      return ms;
    }
  }
  throw new Error("missing deliveries");
}

async function overload(overflow) {
  assert(sessionManager.createSession("occupied"));
  const url = await grant(overflow, 0);
  const denied = await fetch(`http://${url}`, {
    headers: {
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
    },
  });
  assert.equal(denied.status, 503);
  assert.equal(await denied.text(), "Meeting owner unavailable");
  await sessionManager.closeSession("occupied");
  return url;
}
async function run() {
  const active = [];
  for (let i = 0; i < meetings; i++) {
    const room = await reserve();
    const url = i === meetings - 1 ? await overload(room) : undefined;
    await connect(room, 0, url);
    await Promise.all(room.users.slice(1).map((_, j) => connect(room, j + 1)));
    await subscribeSession(room.id);
    active.push(room);
  }
  if (meetings === 100) {
    await assert.rejects(reserve(), MeetingCapacityError);
  }
  assert.equal(peers.length, meetings * people);
  // The WebSocket upgrade completes before the subscribed viewer's
  // second roster check. Start the load clock once all viewers can receive.
  await waitFor(() =>
    active.every((room) =>
      room.users.every((id) => {
        const connection = getConnection(room.id, id);
        return connection && !connection.socket.data.membershipCheck;
      })
    )
  );
  const { rounds, elapsed } = await stream(active);
  await verify(active, rounds, elapsed);
}
function warning(room, serial, targetUserId) {
  const routing = targetUserId ? "personal" : "shared";
  const userId = targetUserId ?? room.users[0];
  return createAlert({
    id: `${routing}:${room.id}:${serial}`,
    triggerUtteranceId: `${room.id}:${serial}`,
    category: targetUserId ? "self_contradiction" : "policy_violation",
    routing,
    targetUserId,
    speaker: {
      type: "TEAM",
      userId,
      speakerId: userId,
      isCurrentUser: true,
      confidence: 1,
      diarizationIndices: [0],
      name: "Fixture",
    },
    title: "Capacity check",
    message: "Synthetic warning",
    severity: "high",
    confidence: 1,
  });
}
async function notify(room, round) {
  const send = [room.publisher.publish(warning(room, round))];
  for (let i = 0; i < (round === 0 ? people : 1); i++) {
    const userId = room.users[room.sent % people];
    const alert = warning(room, room.sent++, userId);
    room.pending.set(alert.id, performance.now());
    send.push(room.publisher.publish(alert));
  }
  await Promise.all(send);
}
async function stream(active) {
  const start = performance.now();
  let rounds = 0;
  const pcm = Buffer.alloc(1024, 7);
  for (let seq = 0; seq < frames; seq++) {
    const target = start + seq * 32;
    if (target > performance.now()) {
      await sleep(target - performance.now());
    }
    maxLag = Math.max(maxLag, performance.now() - target);
    pcm.writeUInt32LE(seq);
    for (const room of active) {
      pcm[4] = room.ordinal;
      const ws = room.sockets[0];
      assert(ws.bufferedAmount < 256 * 1024);
      assert(2 * (seq + 1) - room.acks[0] - room.acks[1] <= 1876);
      for (const c of [0, 1]) {
        pcm[5] = c;
        ws.send(encodeAudio(c, seq, Date.now(), pcm));
      }
    }
    if (seq > 0 && seq % 9375 === 0) {
      console.error(
        JSON.stringify({
          elapsedSeconds: Math.round((performance.now() - start) / 1000),
          audioFrames: seq * meetings * 2,
          deliveries,
          failures,
          maxLagMs: Math.ceil(maxLag),
          rss: process.memoryUsage.rss(),
        })
      );
    }
    if (seq % 64 === 0) {
      peakRss = Math.max(peakRss, process.memoryUsage.rss());
      const event = JSON.stringify({
        type: rounds % 2 ? "vad_silence" : "vad_speaking",
        ts: Date.now(),
      });
      for (const peer of peers) {
        peer.send(event);
      }
      await Promise.all(active.map((room) => notify(room, rounds)));
      rounds++;
    }
    assert.equal(failures, 0);
  }
  // Include the final 32 ms frame in the wall-clock window.
  while (performance.now() - start < seconds * 1000) {
    await sleep(Math.ceil(seconds * 1000 - (performance.now() - start)));
  }
  return { elapsed: performance.now() - start, rounds };
}
async function readBack(active) {
  const store = createS3Client();
  try {
    for (const room of [active[0], active.at(-1)]) {
      for (const channel of [0, 1]) {
        const row = await prisma.recordingSegment.findFirstOrThrow({
          where: { meetingId: room.meetingId, channel },
          orderBy: { offsetSamples: "desc" },
        });
        const result = await store.send(
          new GetObjectCommand({ Bucket: "verification", Key: row.objectKey })
        );
        const bytes = Buffer.from(await result.Body.transformToByteArray());
        assert.equal(bytes.length, row.lengthSamples * 2);
        assert.equal(bytes.readUInt32LE(bytes.length - 1024), frames - 1);
        assert.equal(bytes.at(-1020), room.ordinal);
        assert.equal(bytes.at(-1019), channel);
      }
    }
  } finally {
    store.destroy();
  }
}
async function verify(active, rounds, elapsed) {
  for (const room of active) {
    room.sockets[0].send(
      JSON.stringify({
        type: "audio_end",
        nextSequence: [frames, frames],
        complete: true,
      })
    );
  }
  const ending = performance.now();
  await waitFor(() =>
    active.every(
      (room) =>
        room.acks.every((n) => n === frames) &&
        room.sent === room.received &&
        room.shared.every((n) => n === rounds)
    )
  );
  const drainMs = Math.ceil(performance.now() - ending);
  assert(drainMs <= 3000);
  assert.equal(skippedReceipt, dropFirstAck);
  const checks = rosterChecks();
  assert.equal(checks.receiptFailures, 0);
  assert.equal(
    checks.receipts,
    grouped ? rounds * meetings * people + deliveries : 0
  );
  assert.equal(checks.receiptTimeouts, retryPackets);
  if (dropFirstAck) {
    assert(retryPackets >= 1);
  }
  assert.equal(deliveries, (rounds + people - 1) * meetings);
  for (const room of active) {
    assert.deepEqual(room.speech, [frames, frames]);
    for (const user of room.users) {
      assert.equal(room.vad.get(user), rounds);
    }
  }
  assert.equal(failures, 0);
  assert(peers.every((ws) => ws.readyState === WebSocket.OPEN));
  for (const peer of peers) {
    peer.onclose = null;
  }
  await Promise.all(active.map((room) => closeRecording(room.id)));
  await readBack(active);
  const sealed = await prisma.meetingRuntime.findMany({
    where: {
      sessionId: { in: active.map((room) => room.id) },
      state: "SEALED",
    },
    select: { manifest: true },
  });
  assert.equal(sealed.length, meetings);
  const persisted = await prisma.recordingSegment.aggregate({
    where: { objectKey: { not: null } },
    _count: true,
    _sum: { lengthSamples: true },
  });
  assert.equal(persisted._sum.lengthSamples, frames * meetings * 2 * 512);

  for (const row of sealed) {
    assert.deepEqual(row.manifest.finalSamples, [frames * 512, frames * 512]);
  }
  assert.equal(
    await prisma.recordingSegment.count({
      where: { gapReason: { not: null } },
    }),
    0
  );

  assert.equal(failures, 0);
  assert(
    maxLag < 1500 && percentile(0.95) <= 800,
    "transport exceeded local fixture budgets"
  );
  assert(elapsed >= seconds * 1000 && elapsed < seconds * 1050);
  console.log(
    JSON.stringify({
      profile: "loopback-stub-speech",
      meetings,
      sockets: meetings * people,
      seconds,
      elapsedMs: Math.round(elapsed),
      audioFrames: frames * 2 * meetings,
      segments: persisted._count,
      logicalPcmBytes: persisted._sum.lengthSamples * 2,
      vad: rounds * meetings * people,
      sharedDeliveries: rounds * meetings * people,
      drainMs,
      deliveries,
      failures,
      transport: grouped ? "grouped-receipts" : "redis",
      publishToPersonalSocketP50Ms: percentile(0.5),
      publishToPersonalSocketP95Ms: percentile(0.95),
      maxLagMs: Math.ceil(maxLag),
      peakRss,
      overloadRecovered: true,
      ...rosterChecks(),
    })
  );
}
const stopRecovery = startRecovery();
function rosterChecks() {
  const { histograms, counters } = getMetricsSnapshot();
  return {
    retryPackets,
    skippedReceipt,
    receipts: counters["realtime.alert_ack_total"] ?? 0,
    receiptMs: histograms["realtime.alert_ack_ms"],
    receiptTimeouts: counters["realtime.alert_ack_timeout_total"] ?? 0,
    receiptFailures: counters["realtime.alert_receipt_failed_total"] ?? 0,
    recordingUploadWaitMs: histograms["realtime.recording_upload_wait_ms"],
    recordingWaitMs: histograms["realtime.recording_wait_ms"],
    rosterWaitMs: histograms["realtime.roster_wait_ms"],
    rosterSqlMs: histograms["realtime.roster_sql_ms"],
    rosterRooms: counters["realtime.roster_sessions_total"],
    rosterQueries: counters["realtime.roster_queries_total"],
    delayedChecks: counters["realtime.membership_sweep_unavailable_total"] ?? 0,
    withheld: counters["realtime.alert_displays_withheld_total"] ?? 0,
    timeouts: counters["realtime.alert_membership_unavailable_total"] ?? 0,
  };
}
try {
  await run();
} catch (error) {
  console.error(
    JSON.stringify({ failures, deliveries, maxLag, ...rosterChecks() })
  );
  throw error;
} finally {
  for (const ws of peers) {
    ws.close();
  }
  server.stop();
  await stopRecovery();
  await prisma.$disconnect();
  redis.disconnect();
}
process.exit(0);
