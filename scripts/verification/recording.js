import { deepStrictEqual, rejects, strictEqual } from "node:assert/strict";
import { prisma } from "@larity/db";
import { claimMeeting, recordingCheckpoint } from "@larity/db/meeting-runtime";
import { createS3Client, GetObjectCommand } from "@larity/infra/s3";
import { openRecording } from "../../apps/realtime/src/audio/durable-recording.ts";

const address = process.argv[2];
const local = /^127\.0\.0\.1:\d+$/;
strictEqual(local.test(address), true);
const url = new URL(process.env.DATABASE_URL);
strictEqual(url.hostname, "127.0.0.1");
strictEqual(url.password, "fixture");
const bucket = "verification";
const s3 = createS3Client({
  endpoint: `http://${address}`,
  bucket,
  region: "us-east-1",
  accessKeyId: "fixture-access",
  secretAccessKey: "fixture-secret",
});
try {
  const org = await prisma.org.create({
    data: { name: "Audio", slug: crypto.randomUUID() },
  });
  const client = await prisma.client.create({
    data: { name: "Test", orgId: org.id, slug: "test" },
  });
  const meeting = await prisma.meeting.create({
    data: { title: "Replay", clientId: client.id },
  });
  const scope = { meetingId: meeting.id, orgId: org.id };
  const lease = await claimMeeting(scope, "first");
  const acks = [];
  const ack = (channel, next) => acks.push([channel, next]);
  const recorder = await openRecording(lease, s3, bucket, ack);
  const pcm = Buffer.alloc(1024, 73);
  recorder.append(0, 0, pcm);
  recorder.append(0, 2, pcm);
  recorder.append(1, 0, pcm);
  strictEqual(acks.length, 0);
  deepStrictEqual(await recorder.flush(), [1536, 512]);
  deepStrictEqual(acks.sort(), [
    [0, 2],
    [0, 3],
    [1, 1],
  ]);
  const where = { meetingId: meeting.id };
  const segments = await prisma.recordingSegment.findMany({
    where: { ...where, channel: 0 },
    orderBy: { offsetSamples: "asc" },
  });
  strictEqual(segments.length, 3);
  strictEqual(segments[1].gapReason, "missing capture frames");
  const stored = await s3.send(
    new GetObjectCommand({ Bucket: bucket, Key: segments[0].objectKey })
  );
  deepStrictEqual(Buffer.from(await stored.Body.transformToByteArray()), pcm);
  await prisma.meetingRuntime.update({
    where,
    data: { leaseUntil: new Date(0) },
  });
  const second = await claimMeeting(scope, "second");
  recorder.append(0, 3, pcm);
  await rejects(recorder.flush(), /ownership changed/);
  strictEqual(acks.length, 3);
  const resumed = await openRecording(second, s3, bucket, ack);
  strictEqual(resumed.append(0, 2, pcm), false);
  strictEqual(resumed.append(0, 3, pcm), true);
  await resumed.flush();
  deepStrictEqual(await recordingCheckpoint(second), {
    state: "LIVE",
    mic: 2048n,
    system: 512n,
  });
  console.log(
    "Verified durable recording, gap manifest, stale writer fencing, replay and S3 bytes"
  );
} finally {
  s3.destroy();
  await prisma.$disconnect();
}
