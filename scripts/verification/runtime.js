import { deepStrictEqual, rejects, strictEqual } from "node:assert/strict";
import { prisma } from "@larity/db";
import {
  claimMeeting,
  requestDrain,
  reserveMeeting,
} from "@larity/db/meeting-runtime";
import { redis } from "@larity/db/redis";
import { redisKeys } from "@larity/db/redis/keys";
import { audioCleanupQueue, transcribeQueue } from "@larity/jobs";
import { sleep } from "bun";
import {
  admitHost,
  closeRecording,
  getRecording,
  recover,
} from "../../apps/realtime/src/audio/registry.ts";
import { addConnection } from "../../apps/realtime/src/sessions/session.ts";
import { validateSession } from "../../apps/realtime/src/sessions/validate-session.ts";
import { dispatchDue } from "../../apps/workers/src/runtime/outbox.ts";
import { CommitmentLedger } from "../../packages/meeting-mode/src/commitment/ledger";
import { CostManager } from "../../packages/meeting-mode/src/cost/manager";
import { verifyAudience } from "./alerts/audience";
import { verifySessionCache } from "./alerts/session-cache";

for (const key of ["DATABASE_URL", "REDIS_URL", "S3_ENDPOINT"]) {
  strictEqual(new URL(process.env[key]).hostname, "127.0.0.1");
}
strictEqual(new URL(process.env.DATABASE_URL).password, "fixture");
{
  const id = crypto.randomUUID();
  let attempt = 0;
  const usage = new CostManager({
    get: (key) => redis.get(key),
    eval: async (...args) => {
      attempt++;
      if (attempt === 1) {
        throw new Error("injected outage");
      }
      const stored = await redis.eval(...args);
      if (attempt === 2) {
        throw new Error("injected lost acknowledgement");
      }
      return stored;
    },
  });
  for (let i = 0; i < 3; i++) {
    await usage.recordCost(id, 1e6, 0, "gemini-3.1-flash-lite");
  }
  await usage.closeSession(id);
  const replacement = new CostManager(redis);
  await replacement.primeSessionCost(id);
  strictEqual(await replacement.getSessionCost(id), 0.75);
  strictEqual(
    await replacement.recordCost(id, 1e6, 0, "gemini-3.1-flash-lite"),
    1
  );
  await replacement.closeSession(id);

  // A meeting can return to the original worker after a reconnect.
  await usage.primeSessionCost(id);
  strictEqual(
    await usage.recordCost(id, 1e6, 0, "gemini-3.1-flash-lite"),
    1.25
  );
  await usage.closeSession(id);
  strictEqual(await new CostManager(redis).getSessionCost(id), 1.25);
  const ledger = new CommitmentLedger(redis, id);
  await ledger.insert({
    statement: "Tomorrow",
    normalizedStatement: "Tomorrow",
    timestamp: 1,
    utteranceId: "t",
    speaker: { speakerId: "u", type: "TEAM" },
    topicId: "t",
    type: "timeline",
    embedding: [],
  });
  await ledger.flushPendingSnapshot();
  const restored = new CommitmentLedger(redis, id);
  await restored.hydrateFromSnapshot();
  strictEqual(restored.getAll()[0].statement, "Tomorrow");
  deepStrictEqual(restored.search([1, 0]), []);
  console.log(
    "Verified outage, lost acknowledgement, usage handoff and text-only commitment recovery"
  );
}
await verifySessionCache();
const org = await prisma.org.create({
  data: { name: "runtime", slug: crypto.randomUUID() },
});
const client = await prisma.client.create({
  data: { name: "runtime", orgId: org.id, slug: "runtime" },
});
await prisma.user.create({
  data: { id: "h", name: "test", email: "host@example.invalid", orgId: org.id },
});
const create = async () => {
  const meeting = await prisma.meeting.create({
    data: {
      title: "owner",
      clientId: client.id,
      participants: { create: { userId: "h", role: "HOST" } },
    },
  });
  const scope = { meetingId: meeting.id, orgId: org.id };
  const id = crypto.randomUUID();
  const reserved = await reserveMeeting(scope, "h", id);
  strictEqual(reserved.generation, 1);
  strictEqual(await reserveMeeting(scope, "h", crypto.randomUUID()), null);
  return { scope, id };
};
const { scope, id } = await create();
const { meetingId } = scope;
const mode = process.env.LIVE_ALERT_MODE || "baseline";
const pin = await prisma.meetingRuntime.findUniqueOrThrow({
  where: { meetingId },
});
strictEqual(pin.alertContract, `${mode}-v1`);
const simulateContract = (alertContract) =>
  prisma.meetingRuntime.update({
    where: { meetingId },
    data: { alertContract },
  });
try {
  await simulateContract(mode === "grouped" ? "baseline-v1" : "grouped-v1");
  strictEqual(
    await claimMeeting(scope, "incompatible-owner"),
    null,
    "A different mode cannot take over the recording"
  );
  const { getSessionLedger } = await import(
    "../../apps/workers/src/jobs/summary/commitments.ts"
  );
  await rejects(getSessionLedger(org.id, id, 1), /alert contract/i);
} finally {
  await simulateContract(pin.alertContract);
}
const pinned = await prisma.meetingRuntime.findUniqueOrThrow({
  where: { meetingId },
});
strictEqual(pinned.alertContract, `${mode}-v1`);
strictEqual(pinned.generation, 1);
strictEqual(pinned.owner, "awaiting-host");
await prisma.meetingRuntime.update({
  where: { meetingId },
  data: { leaseUntil: new Date(Date.now() - 60_000) },
});
await recover();
strictEqual(
  (await prisma.meetingRuntime.findUniqueOrThrow({ where: { meetingId } }))
    .state,
  "LIVE"
);
const ticket = crypto.randomUUID();
await redis.set(
  redisKeys.socketTicket(ticket),
  JSON.stringify({ sessionId: id, userId: "h", role: "host" }),
  "EX",
  60
);
deepStrictEqual(await validateSession(id, "h", "host", ticket), scope);
strictEqual(await validateSession(id, "h", "participant", ticket), null);
strictEqual(await validateSession(id, "other", "host", ticket), null);
strictEqual(await validateSession(id, "h", "host"), null);
await verifyAudience(id, scope, "h");
const acks = [];
addConnection(id, {
  data: { role: "host", userId: "h" },
  send: (message) => acks.push(JSON.parse(message)),
});
strictEqual(
  (
    await Promise.all(Array.from({ length: 10 }, () => admitHost(id, scope)))
  ).every(Boolean),
  true
);
const item = getRecording(id);
strictEqual(item.lease.generation, 2);
strictEqual(
  (await prisma.meetingRuntime.findUniqueOrThrow({ where: { meetingId } }))
    .alertsStopped,
  true
);
strictEqual(await claimMeeting(scope, "competing"), null);
item.recording.append(0, 0, Buffer.alloc(1024, 12));
item.recording.append(1, 0, Buffer.alloc(1024, 23));
strictEqual(acks.length, 0);
item.recording.finish([2, 1]);
deepStrictEqual(await item.recording.flush(), [1024, 512]);
deepStrictEqual(acks.map((a) => a.nextSequence).sort(), [1, 2]);
strictEqual(await requestDrain(meetingId, id, "peer"), false);
strictEqual(await requestDrain(meetingId, "mismatch", "h"), false);
strictEqual(await requestDrain(meetingId, id, "h"), true);
await Promise.all([closeRecording(id), closeRecording(id)]);
strictEqual(await admitHost(id, scope), false);
strictEqual(await validateSession(id, "h", "host", ticket), null);
const runtime = await prisma.meetingRuntime.findUniqueOrThrow({
  where: { meetingId },
});
strictEqual(runtime.state, "SEALED");
deepStrictEqual(runtime.manifest.finalSamples, [1024, 512]);
const count = await Promise.all([dispatchDue(), dispatchDue()]);
strictEqual(count[0] + count[1], 1);
const job = await transcribeQueue.getJob(`${meetingId}-1-TRANSCRIBE_MIC`);
deepStrictEqual(job.data, {
  orgId: org.id,
  meetingId,
  sessionId: id,
  s3Prefix: `${org.id}/${meetingId}`,
});
await prisma.meetingOutbox.updateMany({
  where: { meetingId },
  data: { availableAt: new Date(0) },
});
await dispatchDue();
strictEqual(await transcribeQueue.getWaitingCount(), 1);
strictEqual(await audioCleanupQueue.getWaitingCount(), 1);
const abandoned = await create();
strictEqual(
  (
    await prisma.meetingRuntime.findUniqueOrThrow({
      where: { meetingId: abandoned.scope.meetingId },
    })
  ).alertsStopped,
  false
);
const { meetingSessionService } = await import(
  "../../apps/control/src/features/meetings/sessions/meeting-session.service"
);
const sessionId = abandoned.id;
const startedAt = Date.now();
await redis.hset(
  redisKeys.meetingSession(sessionId),
  meetingSessionService.serializeSession({
    sessionId,
    meetingId: abandoned.scope.meetingId,
    userId: "h",
    status: "initializing",
    startedAt,
    lastActivityAt: startedAt,
    utteranceCount: 0,
  })
);
await meetingSessionService.end({ sessionId }, "h");
strictEqual(
  (await meetingSessionService.getStatus(sessionId, "h")).status,
  "ending"
);
strictEqual(
  (await meetingSessionService.end({ sessionId }, "h")).success,
  true
);
await recover();
strictEqual(
  (
    await prisma.meetingRuntime.findUniqueOrThrow({
      where: { sessionId: abandoned.id },
    })
  ).state,
  "SEALED"
);
console.log(
  "Verified owner admission, committed ACKs, tail gaps, duplicate drain, outbox retries and crash recovery"
);
const { encodeAudio } = await import("@larity/contracts/audio");
const { sessionManager } = await import("@larity/stt");
const { startServer } = await import("../../apps/realtime/src/server.ts");
const { id: socketId, scope: socketScope } = await create();
const grant = crypto.randomUUID();
await redis.set(
  redisKeys.socketTicket(grant),
  JSON.stringify({ sessionId: socketId, userId: "h", role: "host" }),
  "EX",
  60
);
const received = [];
sessionManager.connectSession = () => true;
sessionManager.sendAudio = (sid, frame) => received.push([sid, frame[0]]);
process.env.REALTIME_PORT = "0";
const { startSubscriber, stopSubscriber } = await import(
  "../../apps/realtime/src/events/redis/subscriber"
);
const server = await startServer();
const endpoint = `ws://127.0.0.1:${server.server.port}/?sessionId=${socketId}&role=host&userId=h&ticket=${grant}`;
const noEvents = await fetch(endpoint.replace("ws:", "http:"), {
  headers: {
    Connection: "Upgrade",
    Upgrade: "websocket",
    "Sec-WebSocket-Version": "13",
    "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
  },
});
strictEqual(noEvents.status, 503);
strictEqual(await noEvents.text(), "Meeting events unavailable");
strictEqual(
  Boolean(getRecording(socketId)),
  false,
  "Rejected upgrade must leave the recording lease untouched"
);
await startSubscriber();
const socket = new WebSocket(endpoint);
const committed = Promise.withResolvers();
socket.onmessage = (event) => {
  const data = JSON.parse(event.data);
  if (data.type === "audio_recorded") {
    committed.resolve(data);
  }
};
socket.onerror = () => committed.reject(new Error("Socket error"));
socket.onopen = () => {
  const frame = encodeAudio(0, 0, 123, new Uint8Array(1024));
  socket.send(frame);
  socket.send(frame);
  socket.send(JSON.stringify({ type: "audio_end", nextSequence: [1, 0] }));
};
const timeout = setTimeout(
  () => committed.reject(new Error("No durable ACK")),
  5000
);
deepStrictEqual(await committed.promise, {
  type: "audio_recorded",
  channel: 0,
  nextSequence: 1,
});
clearTimeout(timeout);
deepStrictEqual(received, [[socketId, 0]]);
socket.close(1000);
for (let i = 0; i < 80; i++) {
  const row = await prisma.meetingRuntime.findUnique({
    where: { meetingId: socketScope.meetingId },
  });
  if (row.state === "SEALED") {
    break;
  }
  await sleep(25);
}
strictEqual(
  (
    await prisma.meetingRuntime.findUniqueOrThrow({
      where: { sessionId: socketId },
    })
  ).state,
  "SEALED"
);
server.stop();
await stopSubscriber();
console.log(
  "Verified authenticated WebSocket, duplicate suppression, durable ACK and clean close"
);
const { purgeRecording } = await import(
  "../../apps/workers/src/jobs/audio-cleanup/audio-cleanup.worker.ts"
);
const { createS3Client, PutObjectCommand, ListObjectsV2Command } = await import(
  "@larity/infra/s3"
);
const expired = await create();
const oldId = expired.scope.meetingId;
await prisma.$executeRaw`UPDATE meeting_runtimes SET state='DRAINING',"endedAt"=statement_timestamp()-interval '176 minutes',"deleteBy"=statement_timestamp()+interval '4 minutes' WHERE "meetingId"=${oldId}`;
await requestDrain(oldId, expired.id, "h");
const storage = createS3Client();
const Bucket = "verification";
const prefix = `${org.id}/${oldId}`;
const write = (Key) =>
  storage.send(new PutObjectCommand({ Bucket, Key, Body: "fixture" }));
await write(`${prefix}/1/0/part.pcm16`);
await write(`${prefix}/2/0/orphan.pcm16`);
await write(`${prefix}-other/keep`);
await write(`${org.id}/${expired.id}/session_state.json`);
const data = { sessionId: expired.id, orgId: org.id, s3Prefix: prefix };
await rejects(
  purgeRecording(storage, Bucket, { ...data, s3Prefix: `${prefix}-other` }),
  /scope/
);
await purgeRecording(storage, Bucket, data);
await purgeRecording(storage, Bucket, data);
const remaining = await storage.send(
  new ListObjectsV2Command({ Bucket, Prefix: prefix })
);
deepStrictEqual(
  remaining.Contents.map((item) => item.Key),
  [`${prefix}-other/keep`]
);
strictEqual(
  (
    await storage.send(
      new ListObjectsV2Command({ Bucket, Prefix: `${org.id}/${expired.id}/` })
    )
  ).KeyCount,
  0
);
await recover();
const expiredRow = await prisma.meetingRuntime.findUniqueOrThrow({
  where: { meetingId: oldId },
  include: { stages: true },
});
strictEqual(expiredRow.state, "FAILED");
deepStrictEqual(
  expiredRow.stages.map((t) => t.stage),
  ["CLEANUP"]
);
storage.destroy();
console.log(
  "Verified scoped purge, orphan deletion, duplicate cleanup and adjacent prefix isolation"
);
const { verifySavedTranscript } = await import("./saved-transcript.js");
await verifySavedTranscript(await create());
await prisma.$disconnect();
process.exit(0);
