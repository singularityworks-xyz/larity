import { strictEqual } from "node:assert/strict";
import {
  CreateBucketCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { createS3Client } from "@larity/infra/s3";
import { RedisClient, SQL } from "bun";

const [database, queue, storage] = process.argv.slice(2);
const local = /^127\.0\.0\.1:\d+$/;
for (const address of [database, queue, storage]) {
  if (!local.test(address)) {
    throw new Error("Expected an isolated local service");
  }
}
const sql = new SQL(`postgres://postgres:fixture@${database}/postgres`);
const redis = new RedisClient(`redis://${queue}`);
const Bucket = "verification";
const s3 = createS3Client({
  endpoint: `http://${storage}`,
  bucket: Bucket,
  region: "us-east-1",
  accessKeyId: "fixture-access",
  secretAccessKey: "fixture-secret",
});
try {
  await sql`CREATE EXTENSION IF NOT EXISTS vector`;
  const [row] =
    await sql`SELECT '[1,0]'::vector <-> '[1,0]'::vector AS distance`;
  strictEqual(Number(row.distance), 0);
  await s3.send(new CreateBucketCommand({ Bucket }));
  const Key = "fixture/recording";
  await s3.send(new PutObjectCommand({ Bucket, Key, Body: "audio-fixture" }));
  await redis.rpush("sealed", Key);
  strictEqual(await redis.lpop("sealed"), Key);
  const result = await s3.send(new GetObjectCommand({ Bucket, Key }));
  strictEqual(await result.Body.transformToString(), "audio-fixture");
  console.log(
    "Verified pgvector distance, Redis handoff and S3 recording readback"
  );
} finally {
  redis.close();
  await sql.close();
  s3.destroy();
}
