import { prisma } from "@larity/db/client";
import { Prisma } from "@larity/db/prisma";
import { type Segment, validateRecording } from "@larity/infra/recording";
import { createS3Client, getS3Config, type S3Client } from "@larity/infra/s3";
import { getMetricsSnapshot } from "@larity/stt/metrics";
import { type Elysia, t } from "elysia";
import { createRealtimeLogger } from "../logger";
import { streamRecording } from "./recording";

const log = createRealtimeLogger("admin-routes");

const WAV_HEADER_SIZE = 44;
const RIFF_OFFSET = 0;
const FILE_SIZE_OFFSET = 4;
const WAVE_OFFSET = 8;
const FMT_CHUNK_OFFSET = 12;
const FMT_CHUNK_SIZE_OFFSET = 16;
const AUDIO_FORMAT_OFFSET = 20;
const CHANNELS_OFFSET = 22;
const SAMPLE_RATE_OFFSET = 24;
const BYTE_RATE_OFFSET = 28;
const BLOCK_ALIGN_OFFSET = 32;
const BITS_PER_SAMPLE_OFFSET = 34;
const DATA_LABEL_OFFSET = 36;
const DATA_SIZE_OFFSET = 40;

export function createWavHeader(
  dataLength: number,
  sampleRate: number,
  channels: number,
  bitsPerSample: number
): Buffer {
  const header = Buffer.alloc(WAV_HEADER_SIZE);
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;

  header.write("RIFF", RIFF_OFFSET);
  header.writeUInt32LE(36 + dataLength, FILE_SIZE_OFFSET);
  header.write("WAVE", WAVE_OFFSET);

  header.write("fmt ", FMT_CHUNK_OFFSET);
  header.writeUInt32LE(16, FMT_CHUNK_SIZE_OFFSET);
  header.writeUInt16LE(1, AUDIO_FORMAT_OFFSET);
  header.writeUInt16LE(channels, CHANNELS_OFFSET);
  header.writeUInt32LE(sampleRate, SAMPLE_RATE_OFFSET);
  header.writeUInt32LE(byteRate, BYTE_RATE_OFFSET);
  header.writeUInt16LE(blockAlign, BLOCK_ALIGN_OFFSET);
  header.writeUInt16LE(bitsPerSample, BITS_PER_SAMPLE_OFFSET);

  header.write("data", DATA_LABEL_OFFSET);
  header.writeUInt32LE(dataLength, DATA_SIZE_OFFSET);

  return header;
}

type AudioChannel = "0" | "1" | "stereo";

export interface SealedRecording {
  manifest: unknown;
  segments: Segment[];
}

export function findSealedRecording(
  sessionId: string,
  orgId: string
): Promise<SealedRecording | null> {
  return prisma.meetingRuntime.findFirst({
    where: {
      sessionId,
      meeting: { client: { orgId } },
      state: { in: ["SEALED", "PROCESSING", "READY", "PARTIAL", "FAILED"] },
      manifest: { not: Prisma.DbNull },
    },
    select: {
      manifest: true,
      segments: {
        select: {
          channel: true,
          offsetSamples: true,
          lengthSamples: true,
          objectKey: true,
        },
      },
    },
  });
}

export function recordingResponse(
  recording: SealedRecording,
  client: S3Client,
  bucket: string,
  sessionId: string,
  channel: AudioChannel
): Response | null {
  const validated = validateRecording(
    recording.manifest,
    recording.segments,
    channel
  );
  if (!validated.samples) {
    return null;
  }
  const abort = new AbortController();
  const iterator = streamRecording(
    client,
    bucket,
    validated,
    channel,
    abort.signal
  );
  let header = true;
  const stream = new ReadableStream({
    async pull(controller) {
      if (header) {
        header = false;
        controller.enqueue(
          createWavHeader(
            validated.dataLength,
            16_000,
            validated.channelsCount,
            16
          )
        );
        return;
      }
      try {
        const next = await iterator.next();
        if (next.done) {
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      abort.abort();
      await iterator.return(undefined);
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "audio/wav",
      "Content-Length": String(validated.dataLength + WAV_HEADER_SIZE),
      "Content-Disposition": `attachment; filename="session_${sessionId.replace(/[^a-zA-Z0-9_-]/g, "_")}.wav"`,
    },
  });
}

export function addAdminRoutes(app: Elysia): void {
  app.get("/admin/metrics", ({ headers, set }) => {
    const requiredKey = process.env.ADMIN_API_KEY ?? "";
    if (requiredKey) {
      const authHeader = headers.authorization;
      const apiKey = authHeader?.startsWith("Bearer ")
        ? authHeader.slice(7)
        : "";
      if (apiKey !== requiredKey) {
        set.status = 401;
        return { error: "Unauthorized" };
      }
    }
    return getMetricsSnapshot();
  });

  app.get(
    "/admin/sessions/:orgId/:id/audio.wav",
    async ({ params: { orgId, id }, query, headers, set }) => {
      const requiredKey = process.env.ADMIN_API_KEY ?? "";
      const authHeader = headers.authorization;
      const apiKey = authHeader?.startsWith("Bearer ")
        ? authHeader.slice(7)
        : "";
      if (!requiredKey || apiKey !== requiredKey) {
        set.status = 401;
        return { error: "Unauthorized" };
      }
      try {
        const recording = await findSealedRecording(id, orgId);
        if (!recording) {
          set.status = 404;
          return { error: "Session audio not found" };
        }
        const config = getS3Config();
        const response = recordingResponse(
          recording,
          createS3Client(config),
          config.bucket,
          id,
          query?.channel ?? "0"
        );
        if (!response) {
          set.status = 404;
          return { error: "Session audio not found" };
        }
        return response;
      } catch (error) {
        log.error({ err: error, sessionId: id }, "Failed to fetch audio");
        set.status = 502;
        return { error: "Failed to fetch session audio" };
      }
    },
    {
      params: t.Object({ orgId: t.String(), id: t.String() }),
      query: t.Optional(
        t.Object({
          channel: t.Optional(
            t.Union([t.Literal("0"), t.Literal("1"), t.Literal("stereo")])
          ),
        })
      ),
    }
  );
}
