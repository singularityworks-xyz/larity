import { prisma } from "@larity/db/client";
import {
  createS3Client,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  getS3Config,
  ListObjectsV2Command,
  type S3Client,
} from "@larity/infra/s3";
import type { AudioCleanupJobData } from "@larity/jobs";
import { AUDIO_CLEANUP_QUEUE } from "@larity/jobs/meeting-handoffs";
import type { Job } from "bullmq";
import { BaseWorker } from "../../runtime/worker";

export async function purgeRecording(
  client: S3Client,
  bucket: string,
  data: AudioCleanupJobData
) {
  const { sessionId, orgId, s3Prefix } = data;
  const runtime = await prisma.meetingRuntime.findFirstOrThrow({
    where: {
      sessionId,
      meeting: { client: { orgId } },
      deleteBy: { lte: new Date(Date.now() + 300_000) },
    },
    select: { meetingId: true, revision: true },
  });
  const { meetingId, revision } = runtime;
  if (s3Prefix !== `${orgId}/${meetingId}`) {
    throw new Error("Invalid cleanup scope");
  }
  const prefix = `${s3Prefix}/`;
  const deadline = AbortSignal.timeout(120_000);
  // List the first page again after each delete. A final empty page verifies
  // removal, including objects uploaded by an owner that lost its lease.
  for (;;) {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        MaxKeys: 1000,
      }),
      { abortSignal: deadline }
    );
    const objects = (page.Contents ?? []).map(({ Key }) => {
      if (!Key?.startsWith(prefix)) {
        throw new Error("Invalid recording key");
      }
      return { Key };
    });
    if (!objects.length) {
      break;
    }
    const result = await client.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: objects, Quiet: true },
      }),
      { abortSignal: deadline }
    );
    if (result.Errors?.length) {
      throw new Error("Recording deletion incomplete");
    }
  }
  await client.send(
    new DeleteObjectCommand({
      Bucket: bucket,
      Key: `${orgId}/${sessionId}/session_state.json`,
    }),
    { abortSignal: deadline }
  );
  await prisma.meetingStage.update({
    where: {
      meetingId_revision_stage: { meetingId, revision, stage: "CLEANUP" },
    },
    data: { finishedAt: new Date() },
  });
}

export class AudioCleanupWorker extends BaseWorker<
  AudioCleanupJobData,
  { success: boolean }
> {
  private readonly s3Client = createS3Client();
  private readonly bucketName = getS3Config().bucket;
  constructor() {
    super(AUDIO_CLEANUP_QUEUE);
  }
  protected async process(job: Job<AudioCleanupJobData, { success: boolean }>) {
    await purgeRecording(this.s3Client, this.bucketName, job.data);
    return { success: true };
  }
}
